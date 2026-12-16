/**
 * 会话模型（G3）：会话自己记着和谁聊、从哪来，删除统一进归档。
 *
 * 契约见 packages/contracts/src/session-model.ts。这里是群服务这一侧的纯逻辑：
 * - migrateSessionModel：老数据升级。小组的成员名单抄进它名下每个会话，记下原小组名；
 *   老的「最近删除」整批挪进归档（归档时刻取删除时刻）；按已有痕迹认出主会话、派出会话、侧边会话。
 *   可以反复跑，跑过的会话不再动；一条消息、一个会话都不删。
 * - newSession：新建直接开一个和默认成员的会话，落在首页那个群里（库表还按群存，界面不再显示群）。
 * - 派出会话记下派出方和所属主会话；模型起标题；搜索命中带前后文和位置。
 * 会话表没有这几列，落盘走 group_extras 的 sessionModel（见 persist.mjs）。
 */
import {
  BUTLER_GROUP_ID,
  cleanModelTitle,
  DEFAULT_SESSION_MEMBER,
  DEFAULT_SESSION_MEMBER_SETTING_KEY,
  isSessionOrigin,
  SEARCH_RESULT_LIMIT,
  searchSnippet,
} from '@feng/contracts';
import { createGroup, createSession, DEFAULT_GROUP_NAME } from './state.mjs';

function isRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function str(value, fallback = '') {
  return typeof value === 'string' && value !== '' ? value : fallback;
}

function stringList(value) {
  return Array.isArray(value)
    ? [...new Set(value.filter((item) => typeof item === 'string' && item !== ''))]
    : [];
}

function groupMemberIds(group) {
  if (group === undefined || group === null) return [];
  const roster = Array.isArray(group.roster) ? group.roster.map((member) => member?.id) : [];
  const removed = new Set(stringList(group.removedMembers));
  return stringList([...roster, ...(Array.isArray(group.members) ? group.members : [])]).filter(
    (id) => !removed.has(id),
  );
}

/** 成员回的正文（时间线里思考、工具调用、计划另有 role，不算回话）。 */
const REPLY_ROLES = new Set(['message']);

function isUserMessage(message) {
  return message.memberId === 'user' || message.role === 'user';
}

/** 按痕迹认来路：侧边会话标了 side；没有一句是用户说的、却有成员回话的是派出去执行的；其余是主会话。 */
function inferOrigin(session, messages) {
  if (session.kind === 'side') return 'side';
  if (typeof session.mainSessionId === 'string' || typeof session.dispatchedBy === 'string') {
    return 'dispatched';
  }
  const userSpoke = messages.some(isUserMessage);
  const memberSpoke = messages.some((message) => !isUserMessage(message));
  if (!userSpoke && memberSpoke && typeof session.sourceSessionId !== 'string') {
    return 'dispatched';
  }
  return 'main';
}

/**
 * 老数据升级成会话模型。返回改过的会话（好落盘）。
 * 规则：
 * 1. 进过「最近删除」（deletedAt）的会话挪进归档：archived，归档时刻没有就取删除时刻，去掉 deletedAt。
 * 2. 没有 members 的：抄所在小组当前的成员（去掉移出过的），再并上在这个会话里说过话的成员。
 * 3. 没有 origin 的：按 inferOrigin 认；没有 legacyGroupName 的：记下小组名。
 * 老会话不补 primaryMemberId：没点名时照旧按分工规则的默认成员、再退到上一位回话的，收件人和升级前一样。
 * 运行中（每次推群状态前）用 moveTrash: false 再跑一遍，给老路径新建的会话补上成员和来路；
 * 这时不动「最近删除」，老界面的删除、恢复照旧。只看缺字段的会话，都齐了就直接返回。
 */
export function migrateSessionModel(state, options = {}) {
  const moveTrash = options.moveTrash !== false;
  const groups = new Map(state.groups.map((group) => [group.id, group]));
  const pending = state.sessions.filter(
    (session) =>
      (moveTrash && typeof session.deletedAt === 'number') ||
      !Array.isArray(session.members) ||
      !isSessionOrigin(session.origin) ||
      (typeof session.legacyGroupName !== 'string' && groups.has(session.groupId)),
  );
  if (pending.length === 0) return [];
  const pendingIds = new Set(pending.map((session) => session.id));
  const bySession = new Map();
  for (const message of state.messages) {
    if (!pendingIds.has(message.sessionId)) continue;
    const list = bySession.get(message.sessionId) ?? [];
    list.push(message);
    bySession.set(message.sessionId, list);
  }
  const changed = [];
  for (const session of pending) {
    const messages = bySession.get(session.id) ?? [];
    if (moveTrash && typeof session.deletedAt === 'number') {
      session.archived = true;
      if (typeof session.archivedAt !== 'number') session.archivedAt = session.deletedAt;
      delete session.deletedAt;
    }
    const group = groups.get(session.groupId);
    if (!Array.isArray(session.members)) {
      const spoke = messages
        .filter((message) => !isUserMessage(message) && typeof message.memberId === 'string')
        .map((message) => message.memberId);
      session.members = stringList([...groupMemberIds(group), ...spoke]);
    }
    if (!isSessionOrigin(session.origin)) session.origin = inferOrigin(session, messages);
    if (typeof session.legacyGroupName !== 'string' && group !== undefined) {
      session.legacyGroupName = group.name;
    }
    changed.push(session);
  }
  return changed;
}

/** 首启那个群的新名字（和 apps/shell/src/first-run.ts 的 BUTLER_GROUP_NAME 同值）。 */
export const MAIN_SESSION_GROUP_NAME = '主助手';
/** 老版本首启建群用的名字；G3 起数据里不再用它。 */
const LEGACY_BUTLER_GROUP_NAME = '管家'; // 文案检查：放行 迁移老数据里的旧群名和角色名，必须保留
/** 旧角色名换成的新名（和 state.mjs 的 LEGACY_ROLES 一致）。 */
const MAIN_ROLE = '主助手';

/**
 * 老版本首启建的那个群改用新名字。只认首启建的那个：固定编号的，或名叫旧名、成员只有风的；
 * 用户自己起这个名的群不动。名单里成员角色写成旧叫法的，一并换成「主助手」。返回改过的群（好写回库里）。
 */
export function renameLegacyGroups(state) {
  const changed = new Set();
  for (const group of state.groups) {
    if (Array.isArray(group.roster)) {
      for (const member of group.roster) {
        if (isRecord(member) && member['role'] === LEGACY_BUTLER_GROUP_NAME) {
          member['role'] = MAIN_ROLE;
          changed.add(group);
        }
      }
    }
    if (group.name !== LEGACY_BUTLER_GROUP_NAME) continue;
    const members = groupMemberIds(group);
    const firstRun = members.length <= 1 && members.every((id) => id === 'feng');
    if (group.id !== BUTLER_GROUP_ID && !firstRun) continue;
    group.name = MAIN_SESSION_GROUP_NAME;
    changed.add(group);
  }
  return [...changed];
}

/** 新建会话落在哪个群：首页群（风的那个）在就用它，否则当前群；都没有就建一个。 */
function homeGroup(state) {
  const butler = state.groups.find((group) => group.id === BUTLER_GROUP_ID);
  if (butler !== undefined) return butler;
  const active = state.groups.find((group) => group.id === state.activeGroupId);
  if (active !== undefined) return active;
  if (state.groups.length > 0) return state.groups[0];
  const group = createGroup(state, { name: DEFAULT_GROUP_NAME, members: [] });
  state.activeGroupId = group.id;
  return group;
}

/** 新建会话默认接谁：设置里定的成员，没定接风。 */
export function defaultSessionMember(settingValues) {
  const values = isRecord(settingValues) ? settingValues : {};
  return str(values[DEFAULT_SESSION_MEMBER_SETTING_KEY], DEFAULT_SESSION_MEMBER);
}

/**
 * 新建一个会话，直接交给 memberId（不给就按设置的默认成员）。
 * 成员不在群名单里就拉进来，好让群名单、头像这些老逻辑照常认得它。
 */
export function newSession(state, input, settingValues) {
  const record = isRecord(input) ? input : {};
  const memberId = str(record['memberId'], defaultSessionMember(settingValues));
  const group = homeGroup(state);
  if (!groupMemberIds(group).includes(memberId)) {
    const label =
      (Array.isArray(state.availableMembers) ? state.availableMembers : []).find(
        (member) => member?.id === memberId,
      )?.label ?? memberId;
    group.members = stringList([...(group.members ?? []), memberId]);
    if (Array.isArray(group.roster)) group.roster = [...group.roster, { id: memberId, label }];
  }
  const session = createSession(state, {
    ...(str(record['id']) === '' ? {} : { id: str(record['id']) }),
    groupId: group.id,
    ...(str(record['title']) === '' ? {} : { appTitle: str(record['title']) }),
  });
  session.origin = 'main';
  session.members = [memberId];
  session.primaryMemberId = memberId;
  return session;
}

/** 派出会话记下派出方和所属主会话；主会话不存在就只记派出方。 */
export function markDispatched(state, session, input) {
  if (session === null || session === undefined) return;
  const record = isRecord(input) ? input : {};
  const mainSessionId = str(record['mainSessionId']);
  const main =
    mainSessionId === '' ? undefined : state.sessions.find((item) => item.id === mainSessionId);
  session.origin = 'dispatched';
  if (main !== undefined) session.mainSessionId = main.id;
  const dispatchedBy = str(record['dispatchedBy'], str(main?.primaryMemberId));
  if (dispatchedBy !== '') session.dispatchedBy = dispatchedBy;
  const executor = str(record['memberId']);
  if (executor !== '') {
    session.members = stringList([...(session.members ?? []), executor]);
    if (typeof session.primaryMemberId !== 'string') session.primaryMemberId = executor;
  }
}

/**
 * 这次发给的成员记进会话名单：点名拉进来的人以后也算这个会话的成员。
 * 不改 primaryMemberId：没定过接谁的会话照旧跟着分工规则走，规则改了下一条就按新值发。
 */
export function addSessionMembers(session, memberIds) {
  if (session === null || session === undefined) return;
  session.members = stringList([...(session.members ?? []), ...stringList(memberIds)]);
}

/** 这个会话还等着模型起标题：只有首句截出的临时名才换，人改过名、应用起的都不动。 */
export function needsModelTitle(session) {
  return (
    session !== null &&
    session !== undefined &&
    session.titleSource === 'first-message' &&
    session.modelTitleTried !== true
  );
}

/** 第一问第一答：起标题用。 */
export function firstExchange(state, sessionId) {
  const messages = state.messages.filter((message) => message.sessionId === sessionId);
  const question = messages.find(isUserMessage);
  const answer = messages.find(
    (message) => !isUserMessage(message) && REPLY_ROLES.has(message.role) && message.text !== '',
  );
  if (question === undefined || answer === undefined) return null;
  return { userText: question.text, replyText: answer.text };
}

/** 收下模型起的标题；收拾完是空串或期间被人改了名，就不换。回 true 表示换了。 */
export function applyModelTitle(session, raw) {
  if (session === null || session === undefined) return false;
  session.modelTitleTried = true;
  if (session.titleSource !== 'first-message') return false;
  const title = cleanModelTitle(typeof raw === 'string' ? raw : '');
  if (title === '') return false;
  session.title = title;
  session.titleSource = 'model-summary';
  return true;
}

/**
 * 正文搜索：每条命中带会话标题、前后文、高亮位置、消息在会话里的第几条和是否归档。
 * 最新的在前，最多 SEARCH_RESULT_LIMIT 条。
 */
export function searchMessages(state, keyword, limit = SEARCH_RESULT_LIMIT) {
  const needle = typeof keyword === 'string' ? keyword.trim() : '';
  if (needle === '') return [];
  const sessions = new Map(state.sessions.map((session) => [session.id, session]));
  const positions = new Map();
  const hits = [];
  const ordered = [...state.messages].sort(
    (left, right) => left.at - right.at || (left.seq ?? 0) - (right.seq ?? 0),
  );
  for (const message of ordered) {
    const position = (positions.get(message.sessionId) ?? 0) + 1;
    positions.set(message.sessionId, position);
    const session = sessions.get(message.sessionId);
    if (session === undefined || typeof session.deletedAt === 'number') continue;
    const found = searchSnippet(typeof message.text === 'string' ? message.text : '', needle);
    if (found === null) continue;
    hits.push({
      sessionId: message.sessionId,
      sessionTitle: session.title,
      messageId: message.id,
      memberId: str(message.memberId),
      role: str(message.role),
      at: message.at,
      ...found,
      position,
      archived: session.archived === true,
    });
  }
  return hits.reverse().slice(0, limit);
}

const MODEL_FIELDS = [
  'origin',
  'members',
  'primaryMemberId',
  'dispatchedBy',
  'mainSessionId',
  'legacyGroupName',
  'modelTitleTried',
];

/** 落盘用：每个会话的模型字段。 */
export function sessionModelEntries(state) {
  return state.sessions
    .filter((session) => isSessionOrigin(session.origin))
    .map((session) => [
      session.id,
      Object.fromEntries(
        MODEL_FIELDS.filter((key) => session[key] !== undefined).map((key) => [
          key,
          Array.isArray(session[key]) ? [...session[key]] : session[key],
        ]),
      ),
    ]);
}

/** 读回：会话还在、形状对得上才补回内存。 */
export function restoreSessionModel(session, payload) {
  if (session === undefined || session === null || !isRecord(payload)) return;
  if (isSessionOrigin(payload['origin'])) session.origin = payload['origin'];
  if (Array.isArray(payload['members'])) session.members = stringList(payload['members']);
  for (const key of ['primaryMemberId', 'dispatchedBy', 'mainSessionId', 'legacyGroupName']) {
    if (typeof payload[key] === 'string' && payload[key] !== '') session[key] = payload[key];
  }
  if (payload['modelTitleTried'] === true) session.modelTitleTried = true;
}
