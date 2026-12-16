/**
 * M8 群与消息时间线纯逻辑。
 *
 * 这里只处理数据与规则：建群来回切、角色表、消息排序与游标分页、会话标题/搜索/归档、
 * 活动收件箱、用量与占用、预览实例复用、头像引用。不画界面、不执行成员命令。
 */
import {
  DEFAULT_AVATAR_ICONS,
  createAvatarState,
  getAvatar,
  setAvatar,
  validateAvatarUpload,
} from './avatar.mjs';
import { normalizeGroupMembers } from './mentions.mjs';
import { sideForkSource } from './fork-context.mjs';

export { createAvatarState, getAvatar, setAvatar, validateAvatarUpload };

export const PAGE_SIZE = 30;
export const ROLE_TABLE = Object.freeze(['主助手', '执行成员', '审阅成员', '观察成员']);
/**
 * 改名前存下的角色叫法：「主脑」现在叫「主助手」；「管家」这个角色也并进「主助手」（G3：数据里不再用这个名字）。
 * 老数据读到先换名，别被角色表过滤掉。
 */
const LEGACY_ROLES = new Map([
  ['主脑', '主助手'], // 文案检查：放行 迁移老存档里的旧角色名，必须保留
  ['管家', '主助手'], // 文案检查：放行 迁移老存档里的旧角色名，必须保留
]);

/** 老叫法换成现在的名字；不认识的照旧返回，接着按 ROLE_TABLE 过滤。 */
export function normalizeGroupRoles(roles) {
  if (!Array.isArray(roles)) return [];
  // 两个旧叫法都并进「主助手」时会重复：去重，顺序按第一次出现。
  return [...new Set(roles.map((item) => LEGACY_ROLES.get(str(item)) ?? str(item)))];
}
/** 第一次打开自动建的那个群叫什么：界面以后可能改字，先在这里定。 */
export const DEFAULT_GROUP_NAME = '主对话';

/**
 * 主会话里那位（风）：注册表只报名号和显示名，没有角色字段，只能按编号或显示名认。
 * 角色名现在叫「主助手」；老注册表、老首启数据里写的旧叫法照样认得。
 */
const BUTLER_MEMBER_ID = 'feng';
const BUTLER_LABELS = new Set(['主助手', '管家']); // 文案检查：放行 认老数据里的旧角色名，必须保留
export const ACTIVITY_STATES = Object.freeze(['unread', 'running', 'waiting_reply', 'read']);
export const MESSAGE_SORTS = Object.freeze(['time', 'reverse']);
export const AVATAR_KINDS = Object.freeze(['guardian', 'official', 'custom-member', 'group']);

function isRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function str(value, fallback = '') {
  return typeof value === 'string' && value !== '' ? value : fallback;
}

function number(value, fallback = 0) {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

const TITLE_SEGMENTER = new Intl.Segmenter('zh-CN', { granularity: 'grapheme' });

/** 自动标题按字形簇取前 24 段，截断了在末尾补「…」，省略号不占这 24 段。 */
const ATTACHMENT_LINE = /^\[附件:([^:\]\r\n]+):[^\]\r\n]+\]$/u;

function firstLineTitle(text) {
  const line = text.split(/[\r\n]/)[0]?.trim() ?? '';
  if (line === '') return '';
  // 只发了附件：标题写文件名，不拿整段位置标记当标题
  const firstLine = ATTACHMENT_LINE.exec(line)?.[1] ?? line;
  const parts = [...TITLE_SEGMENTER.segment(firstLine)].map((part) => part.segment);
  return parts.length > 24 ? `${parts.slice(0, 24).join('')}…` : firstLine;
}

/** 标题只从应用自己写的 source 或用户正文首句取；成员 title 字段永不作为真源。 */
function appTitle(input) {
  const record = isRecord(input) ? input : {};
  const own = str(record['appTitle']);
  if (own !== '') {
    return own;
  }
  const text = str(record['text']);
  if (text === '') {
    return '';
  }
  return firstLineTitle(text) || DEFAULT_TITLE;
}

function isUserMessage(message) {
  return message.role === 'user' || message.memberId === 'user';
}

/** 还没说话的会话叫这个；界面上会话统一叫「对话」（2026-12-01 页面文字统一）。 */
const DEFAULT_TITLE = '新对话';
/** 改名前存下的默认标题，读到就换成现在的叫法；人自己改过名的不动。 */
const OLD_DEFAULT_TITLE = '新会话';

/** 老数据里没有标题的会话，读取时按用户首句补一次；没有用户首句就写「新对话」。 */
export function ensureSessionTitles(state) {
  const firstUser = new Map();
  for (const message of sortedMessages(state)) {
    if (isUserMessage(message) && !firstUser.has(message.sessionId)) {
      firstUser.set(message.sessionId, message);
    }
  }
  let changed = false;
  for (const session of state.sessions) {
    if (session.title === OLD_DEFAULT_TITLE && session.titleSource !== 'renamed') {
      session.title = DEFAULT_TITLE;
      changed = true;
      continue;
    }
    if (session.title !== '' || session.titleSource === 'renamed') continue;
    const message = firstUser.get(session.id);
    session.title =
      message === undefined ? DEFAULT_TITLE : firstLineTitle(message.text) || DEFAULT_TITLE;
    session.titleSource = 'first-message';
    changed = true;
  }
  return changed;
}

function messageRank(message) {
  return `${String(message.at).padStart(16, '0')}|${String(message.seq).padStart(12, '0')}`;
}

let seq = 0;
function nextId(prefix) {
  seq += 1;
  return `${prefix}-${Date.now().toString(36)}-${seq.toString(36)}`;
}

export function createGroupState(now = Date.now()) {
  return {
    groups: [],
    activeGroupId: '',
    sessions: [],
    messages: [],
    inbox: [],
    usage: [],
    env: {},
    /** 会话环境按成员再按会话号存一份：右栏「对话概览」按当前会话取；env 留每个成员最新一份给状态栏。 */
    envBySession: {},
    context: [],
    previews: { instanceId: '', sources: [], opens: 0 },
    avatars: createAvatarState(),
    sideQuestions: new Map(),
    // 单成员暂停与运行态一样是临时状态：不落盘，重启后由成员重新上线恢复。
    memberPauses: new Map(),
    availableMembers: [],
    // 自动建过「主对话」没有：建过一次就记下，群被删光之后也不再自动建。
    defaultGroupCreated: false,
    allPaused: false,
    memberNotice: null,
    noticeSeq: 0,
    createdAt: now,
  };
}

/** 建群：编号由调用方决定，同一个编号只准有一个群，重复的报错返回、不建。 */
export function createGroup(state, input) {
  const record = isRecord(input) ? input : {};
  const id = str(record['id'], nextId('group'));
  if (state.groups.some((item) => item.id === id)) {
    return { ok: false, error: 'group-id-exists' };
  }
  const roles = normalizeGroupRoles(record['roles']).filter((item) => ROLE_TABLE.includes(item));
  const roster = normalizeGroupMembers(record['members']);
  const group = {
    id,
    name: str(record['name'], '新群'),
    members: roster.map((member) => member.id),
    roster,
    roles: roles.length > 0 ? [...new Set(roles)] : ['主助手', '执行成员'],
    createdAt: number(record['createdAt'], Date.now()),
  };
  state.groups.push(group);
  if (state.activeGroupId === '') {
    state.activeGroupId = group.id;
  }
  return group;
}

/** 名单里哪个是主会话那位：注册表带了角色就按角色认，其次按编号或显示名，都没有就取第一位。 */
export function butlerMemberOf(members) {
  const list = (Array.isArray(members) ? members : []).filter(
    (item) => isRecord(item) && str(item['id']) !== '',
  );
  const butler = list.find(
    (item) =>
      BUTLER_LABELS.has(str(item['role'])) ||
      BUTLER_LABELS.has(str(item['label'])) ||
      str(item['id']) === BUTLER_MEMBER_ID,
  );
  return butler ?? list[0] ?? null;
}

/** 库里建过群没有：现在有群，或者以前自动建过（删光了也不再建）。 */
export function hasGroupHistory(state) {
  return state.defaultGroupCreated === true || state.groups.length > 0;
}

/**
 * 第一次打开就有一个能直接打字的对话：成员名单第一次到达、库里从来没建过群时，
 * 建「主对话」，只放管家，角色照 createGroup 默认，再建一个空会话设为当前。
 * 名单还没到、已经有群、或以前建过，返回 null 什么都不做。
 */
export function createDefaultGroup(state, members) {
  if (hasGroupHistory(state)) {
    return null;
  }
  const butler = butlerMemberOf(members);
  if (butler === null) {
    return null;
  }
  const id = str(butler['id']);
  const group = createGroup(state, {
    name: DEFAULT_GROUP_NAME,
    members: [{ id, label: str(butler['label'], id) }],
  });
  // 老库里当前群指针可能停在已经不存在的群上，这里点名指到新群。
  state.activeGroupId = group.id;
  state.defaultGroupCreated = true;
  return { group, session: createSession(state, { groupId: group.id }) };
}

/** 切群只是改当前指针，两个群的数据互不影响，来回切不重开服务。 */
/**
 * 换当前群，当前对话跟着换：那个群里有对话就取最近更新的一条（归档的、进了「最近删除」的不算），
 * 空群就清空（currentSessionId 为空串），不让页头、消息流和输入框停在上一个群的对话上。
 */
export function switchGroup(state, groupId) {
  const group = state.groups.find((item) => item.id === groupId);
  if (group === undefined) {
    return null;
  }
  state.activeGroupId = group.id;
  state.currentSessionId = latestSessionIn(state, group.id);
  return group;
}

/** 群里最近更新、还看得见的那条对话；一条没有回空串。 */
export function latestSessionIn(state, groupId) {
  let latest = null;
  for (const session of state.sessions) {
    if (session.groupId !== groupId || session.archived === true) continue;
    if (typeof session.deletedAt === 'number') continue;
    if (latest === null || session.updatedAt >= latest.updatedAt) latest = session;
  }
  return latest?.id ?? '';
}

export function activeGroup(state) {
  return state.groups.find((group) => group.id === state.activeGroupId) ?? null;
}

/** 管家群的群编号：和 packages/contracts 的 BUTLER_GROUP_ID 同值，这个群不许删。 */
export const BUTLER_GROUP_ID = 'group-butler';
/** 群名最长多少字：和改会话名同一个上限，直接发命令也拦得住。 */
export const GROUP_NAME_LIMIT = 40;

/** 群里还在回话的会话编号：删群、移出正在回话的成员之前先看这里。 */
export function runningSessionsInGroup(state, groupId) {
  return state.sessions
    .filter((session) => session.groupId === groupId && isRunningIn(state, session.id))
    .map((session) => session.id);
}

/** 这个成员在群里还有没有在回话的会话：有就不移，等它说完再移。 */
function memberRunningInGroup(state, groupId, memberId) {
  const running = state.running instanceof Map ? state.running : new Map();
  return state.sessions.some((session) => {
    if (session.groupId !== groupId) return false;
    const counts = running.get(session.id);
    return counts instanceof Map && counts.has(memberId);
  });
}

/**
 * 删群：管家群不让删；群里有在跑的会话也不删（回错误码，由服务端说给人听）。
 * 这里只摘掉群本身，群里的会话编号一并交回，由服务端走既有的删会话路径
 * （连消息、落盘、给别的插件的「会话已删」广播一起清）。删的是当前群时，当前群指针挪到剩下的第一个群。
 */
export function deleteGroup(state, groupId) {
  const id = str(groupId);
  const index = state.groups.findIndex((item) => item.id === id);
  if (index === -1) {
    return { ok: false, error: 'group-not-found' };
  }
  if (id === BUTLER_GROUP_ID) {
    return { ok: false, error: 'butler-group' };
  }
  if (runningSessionsInGroup(state, id).length > 0) {
    return { ok: false, error: 'group-busy' };
  }
  const sessionIds = state.sessions
    .filter((session) => session.groupId === id)
    .map((session) => session.id);
  const [group] = state.groups.splice(index, 1);
  if (state.activeGroupId === id) {
    state.activeGroupId = state.groups[0]?.id ?? '';
  }
  return { ok: true, group, sessionIds };
}

/** 改群名：两头空白去掉，最多 GROUP_NAME_LIMIT 字；空名字报错、名字不动。 */
export function updateGroup(state, groupId, name) {
  const group = state.groups.find((item) => item.id === str(groupId));
  if (group === undefined) {
    return { ok: false, error: 'group-not-found' };
  }
  const next = str(name).trim().slice(0, GROUP_NAME_LIMIT);
  if (next === '') {
    return { ok: false, error: 'empty-name' };
  }
  group.name = next;
  group.updatedAt = Date.now();
  return { ok: true, group };
}

/**
 * 移出成员：群名单和编号表一起去掉，编号记进 removedMembers——点名点到他也不会被悄悄拉回群，
 * 之后发给这个群的话不再发给他。这位成员正在群里的会话回话时不移（回错误码），等它说完再移。
 */
export function removeMember(state, groupId, memberId) {
  const group = state.groups.find((item) => item.id === str(groupId));
  if (group === undefined) {
    return { ok: false, error: 'group-not-found' };
  }
  const id = str(memberId);
  const inMembers = Array.isArray(group.members) && group.members.includes(id);
  const inRoster = Array.isArray(group.roster) && group.roster.some((member) => member.id === id);
  if (id === '' || (!inMembers && !inRoster)) {
    return { ok: false, error: 'member-not-in-group' };
  }
  if (memberRunningInGroup(state, group.id, id)) {
    return { ok: false, error: 'member-running' };
  }
  if (Array.isArray(group.members)) {
    group.members = group.members.filter((item) => item !== id);
  }
  if (Array.isArray(group.roster)) {
    group.roster = group.roster.filter((member) => member.id !== id);
  }
  const removed = Array.isArray(group.removedMembers) ? group.removedMembers : [];
  if (!removed.includes(id)) {
    group.removedMembers = [...removed, id];
  }
  group.updatedAt = Date.now();
  return { ok: true, group };
}

export function setGroupRoles(state, groupId, roles) {
  const group = state.groups.find((item) => item.id === groupId);
  if (group === undefined) {
    return null;
  }
  const nextRoles = normalizeGroupRoles(roles).filter((item) => ROLE_TABLE.includes(item));
  group.roles = nextRoles.length > 0 ? [...new Set(nextRoles)] : ['主助手', '执行成员'];
  group.updatedAt = Date.now();
  return group;
}

export function createSession(state, input) {
  const record = isRecord(input) ? input : {};
  // 成员传来的 title 一眼都不看：标题真源只能是应用自产字段或正文首句。
  const title = appTitle(record);
  const session = {
    id: str(record['id'], nextId('session')),
    groupId: str(record['groupId'], state.activeGroupId),
    title,
    titleSource: str(record['appTitle']) !== '' ? 'app-generated' : 'first-message',
    archived: false,
    createdAt: number(record['createdAt'], Date.now()),
    updatedAt: number(record['updatedAt'], number(record['createdAt'], Date.now())),
  };
  state.sessions.push(session);
  return session;
}

/** 派活起的对话名最多这么多字：超出截断加省略号，全名另存 fullTitle 供悬停看。 */
export const DISPATCH_TITLE_MAX = 30;

/** 派活对话名：按字形数截到 DISPATCH_TITLE_MAX 个字，超了补「…」；只取任务标题首行。 */
export function dispatchSessionTitle(taskTitle) {
  const line = str(taskTitle).split(/\r?\n/)[0].trim();
  const parts = [...TITLE_SEGMENTER.segment(line)].map((part) => part.segment);
  return parts.length > DISPATCH_TITLE_MAX
    ? `${parts.slice(0, DISPATCH_TITLE_MAX).join('')}…`
    : line;
}

/**
 * 派活新开的对话按任务标题起名：会话已经在（界面建的、之前开过的、老历史）一律原样不动，
 * 只有还没建过才新建一条，标题记成应用自产，成员回话和用户首句都不会再把它改回去。
 * 任务标题为空时不建，交回 sessionFor 照老规矩建占位会话。
 */
export function openDispatchSession(state, input) {
  const record = isRecord(input) ? input : {};
  const id = str(record['sessionId']);
  if (id === '') return null;
  const existing = state.sessions.find((item) => item.id === id);
  if (existing !== undefined) return existing;
  const fullTitle = str(record['taskTitle']).split(/\r?\n/)[0].trim();
  const title = dispatchSessionTitle(fullTitle);
  if (title === '') return null;
  const groupId = str(record['groupId']);
  const known = groupId !== '' && state.groups.some((group) => group.id === groupId);
  const session = createSession(state, {
    id,
    groupId: known ? groupId : state.activeGroupId,
    appTitle: title,
    createdAt: number(record['at'], Date.now()),
  });
  if (fullTitle !== title) session.fullTitle = fullTitle;
  return session;
}

/**
 * 派活发给成员的那句话记进这段对话，当用户这边的一句：不然对话里只有成员的回答，
 * 看不出当初派了什么（定时任务那段「定时：…」对话就是这样，走查第 80 条）。
 * 记的是派活原话，不带派活卡和规则；同一句话紧挨着重发（起会话失败重试）不再记第二遍。
 * 会话不在或话是空的回 null。
 */
export function appendDispatchPrompt(state, input) {
  const record = isRecord(input) ? input : {};
  const sessionId = str(record['sessionId']);
  const text = str(record['prompt']).trim();
  if (sessionId === '' || text === '') return null;
  const session = state.sessions.find((item) => item.id === sessionId);
  if (session === undefined) return null;
  const last = findLastInSession(state, sessionId);
  if (last !== null && isUserMessage(last) && last.text === clipMessageText(text)) return null;
  return appendMessage(state, {
    sessionId,
    groupId: session.groupId,
    text,
    memberId: 'user',
    role: 'user',
    at: number(record['at'], Date.now()),
    detail: { source: 'dispatch' },
  });
}

/** 这段对话里最后一条消息（按表里的顺序），没有回 null。 */
function findLastInSession(state, sessionId) {
  for (let index = state.messages.length - 1; index >= 0; index -= 1) {
    if (state.messages[index].sessionId === sessionId) return state.messages[index];
  }
  return null;
}

export function renameSession(state, sessionId, title) {
  const session = state.sessions.find((item) => item.id === sessionId);
  if (session === undefined) {
    return null;
  }
  const next = str(title);
  if (next === '') {
    return null;
  }
  // S24：改名也按界面规范的 40 字上限截断，光靠前端 maxLength 挡不住直接发命令。
  session.title = next.slice(0, 40);
  session.titleSource = 'renamed';
  // 人自己改了名：派活留的任务全名不再对得上，悬停改看新名字。
  delete session.fullTitle;
  session.updatedAt = Date.now();
  return session;
}

export function searchSessions(state, keyword) {
  const needle = str(keyword);
  if (needle === '') {
    return [];
  }
  ensureSessionTitles(state);
  // S24：中文不受影响，英文标题两侧转小写再匹配，搜大小写不敏感。
  const folded = needle.toLowerCase();
  return state.sessions
    .filter(
      (session) =>
        typeof session.deletedAt !== 'number' && session.title.toLowerCase().includes(folded),
    )
    .sort((left, right) => right.updatedAt - left.updatedAt);
}

export function archiveSession(state, sessionId) {
  const session = state.sessions.find((item) => item.id === sessionId);
  // 成员还在回话时不归档：跟 trashSession 一样返回 null，免得徽标还挂着回话却找不到会话。
  if (session === undefined || isRunningIn(state, sessionId)) {
    return null;
  }
  session.archived = true;
  // S24：记下归档时刻，界面「最近归档在前」和撤销排期都用它。
  session.archivedAt = Date.now();
  session.updatedAt = Date.now();
  return session;
}

/** 「最近删除」里留多久才彻底删：7 天，够回头找，又不让删掉的东西一直占着。 */
export const TRASH_KEEP_MS = 7 * 24 * 60 * 60 * 1000;

function isRunningIn(state, sessionId) {
  const running = state.running instanceof Map ? state.running.get(sessionId) : undefined;
  return running !== undefined && running.size > 0;
}

/** 删会话先进「最近删除」：列表里不显示，7 天内能恢复。成员还在回话时不删，返回 null。 */
export function trashSession(state, sessionId, now = Date.now()) {
  const session = state.sessions.find((item) => item.id === sessionId);
  if (session === undefined || isRunningIn(state, sessionId)) return null;
  session.deletedAt = now;
  session.updatedAt = now;
  return session;
}

/** 从「最近删除」拿回来，回到原来所在的列表（归档的还在归档里）。 */
export function untrashSession(state, sessionId) {
  const session = state.sessions.find((item) => item.id === sessionId);
  if (session === undefined || session.deletedAt === undefined) return null;
  delete session.deletedAt;
  session.updatedAt = Date.now();
  return session;
}

/** 「最近删除」里放满保留期的会话编号，到点彻底删。 */
export function expiredTrash(state, now = Date.now(), keepMs = TRASH_KEEP_MS) {
  return state.sessions
    .filter((item) => typeof item.deletedAt === 'number' && now - item.deletedAt >= keepMs)
    .map((item) => item.id);
}

/**
 * 彻底删掉一个会话：消息、收件箱、压缩记录、草稿、排队等发、侧边提问快照和预览来源一起删，找不回。
 * 成员还在这个会话里回话时不删，返回 null。
 */
export function deleteSession(state, sessionId) {
  const index = state.sessions.findIndex((item) => item.id === sessionId);
  if (index === -1 || isRunningIn(state, sessionId)) return null;
  const [session] = state.sessions.splice(index, 1);
  state.messages = state.messages.filter((message) => message.sessionId !== sessionId);
  state.inbox = state.inbox.filter((entry) => entry.sessionId !== sessionId);
  state.context = state.context.filter((row) => row.sessionId !== sessionId);
  if (state.drafts instanceof Map) state.drafts.delete(sessionId);
  if (state.queues instanceof Map) state.queues.delete(sessionId);
  if (state.running instanceof Map) state.running.delete(sessionId);
  if (state.sideQuestions instanceof Map) state.sideQuestions.delete(sessionId);
  // 预览来源可能已经替这个会话打开过：留着会指向不存在的会话，一并丢掉。
  if (isRecord(state.previews) && Array.isArray(state.previews.sources)) {
    state.previews.sources = state.previews.sources.filter(
      (source) => str(isRecord(source) ? source['sessionId'] : undefined) !== sessionId,
    );
  }
  return session;
}

export function restoreSession(state, sessionId) {
  const session = state.sessions.find((item) => item.id === sessionId);
  if (session === undefined) {
    return null;
  }
  // 本来就没归档：原样返回，别把 updatedAt 顶成当前时间、把会话顶到列表最前。
  if (session.archived !== true) {
    return session;
  }
  session.archived = false;
  session.updatedAt = Date.now();
  return session;
}

/**
 * 按 messageRank 把一条消息插进已经排好序的消息表：二分找落点，一次 splice 搬过去。
 * appendMessage 每个分片都走这里，原来每条都整表重排，6000 条的长会话追加要拖到秒级；
 * 二分插入与全量排序等价：rank 相同就落在同 rank 的最后（先 push 再稳定排序也是这个结果）。
 */
function insertMessageByRank(messages, message) {
  const rank = messageRank(message);
  let low = 0;
  let high = messages.length;
  while (low < high) {
    const mid = (low + high) >> 1;
    if (messageRank(messages[mid]).localeCompare(rank) <= 0) {
      low = mid + 1;
    } else {
      high = mid;
    }
  }
  messages.splice(low, 0, message);
}

/** 一条消息正文最多留这么多字：一次粘贴整份日志也不会把会话和落盘拖死。 */
export const MESSAGE_TEXT_LIMIT = 200000;

/** 超长正文截到上限，末尾注明原长，好让用户知道后半截没存下来。 */
function clipMessageText(text) {
  if (text.length <= MESSAGE_TEXT_LIMIT) {
    return text;
  }
  return `${text.slice(0, MESSAGE_TEXT_LIMIT)}（超长，已截断，原长 ${text.length} 字）`;
}

/** 消息入库后按游标分页：取「早于 cursor」的最近 30 条，再按时间从小到大给出。 */
export function appendMessage(state, input) {
  const record = isRecord(input) ? input : {};
  const at = number(record['at'], Date.now());
  const message = {
    id: str(record['id'], nextId('msg')),
    sessionId: str(record['sessionId'], 'idle'),
    groupId: str(record['groupId'], state.activeGroupId),
    text: clipMessageText(str(record['text'])),
    memberId: str(record['memberId'], 'fake-member'),
    role: str(record['role'], 'member'),
    at,
    seq: number(record['seq'], ++seq),
  };
  if (isRecord(record['detail'])) message.detail = record['detail'];
  // 同一条（同 id 更新）先取出旧的再插，表里不留两份；rank 决定它落在哪儿。
  const staleIndex = state.messages.findIndex((item) => item.id === message.id);
  if (staleIndex !== -1) state.messages.splice(staleIndex, 1);
  insertMessageByRank(state.messages, message);
  const session = state.sessions.find((item) => item.id === message.sessionId);
  if (session !== undefined) {
    // 还挂着占位的「新对话」（应用先说过话、读取时补过占位名）也算没起名：用户第一句一到就换成这句
    const untitled =
      session.title === '' ||
      ((session.titleSource === 'first-message' || session.titleSource === undefined) &&
        (session.title === DEFAULT_TITLE || session.title === OLD_DEFAULT_TITLE));
    if (untitled && session.titleSource !== 'renamed' && isUserMessage(message)) {
      session.title = appTitle(message) || DEFAULT_TITLE;
      session.titleSource = 'first-message';
    }
    session.updatedAt = Math.max(session.updatedAt, at);
  }
  return message;
}

/**
 * S28：换成员接手时先落一条接手提示。它是新成员那一轮的第一块，
 * 提要原文与上一位是谁都带在 detail 里，界面照它画，不再另写一份摘要。
 */
export function appendHandoff(state, input) {
  const record = isRecord(input) ? input : {};
  const message = appendMessage(state, { ...record, role: 'handoff' });
  const detail = isRecord(record['detail']) ? record['detail'] : {};
  message.detail = detail;
  message.round = number(record['round'], 1);
  message.updatedAt = message.at;
  return message;
}

function sortedMessages(state) {
  return [...state.messages].sort((left, right) =>
    messageRank(left).localeCompare(messageRank(right)),
  );
}

export function listMessages(state, options = {}) {
  const record = isRecord(options) ? options : {};
  const sessionId = str(record['sessionId']);
  let rows = sortedMessages(state);
  if (sessionId !== '') {
    rows = rows.filter((message) => message.sessionId === sessionId);
  }
  if (str(record['sort']) === 'reverse') {
    rows = rows.reverse();
  }
  return rows.map((message) => ({ ...message, content: message.text }));
}

/** 复制过去的工具调用不带审批：那张卡挂在原会话里，分出去的会话不再显示签条。 */
function forkedDetail(detail) {
  if (!isRecord(detail)) return undefined;
  const rest = { ...detail };
  delete rest.approval;
  delete rest.approvalId;
  delete rest.approvalExpiredBy;
  return rest;
}

/** 把原会话的几句复制进分出去的会话：另编号，轮次照旧。 */
function copyForkMessages(state, fork, source, messages) {
  const copies = [];
  for (const message of messages) {
    const copy = appendMessage(state, {
      sessionId: fork.id,
      groupId: source.groupId,
      text: message.text,
      memberId: message.memberId,
      role: message.role,
      at: message.at,
      detail: forkedDetail(message.detail),
    });
    if (typeof message.round === 'number') copy.round = message.round;
    copies.push(copy);
  }
  return copies;
}

/** 侧边分叉：摘要单独一条系统消息，排在复制过来的对话前面，时刻落在原会话压缩那一刻。 */
function appendForkSummary(state, fork, source, carry) {
  const first = carry.messages[0];
  const at =
    typeof carry.at === 'number' ? carry.at : first === undefined ? fork.createdAt : first.at - 1;
  return appendMessage(state, {
    sessionId: fork.id,
    groupId: source.groupId,
    text: carry.summary,
    memberId: 'system',
    role: 'system',
    at,
  });
}

/** 侧边分叉：前情是摘要加摘要之后的全部对话，照 fork-context.mjs 算好的顺序复制过来。 */
function forkSideCopies(state, source, fork, carry) {
  if (carry.summary !== '') {
    appendForkSummary(state, fork, source, carry);
  }
  return copyForkMessages(state, fork, source, carry.messages);
}

/** 复制完：记下分叉点那句在原会话里的编号，更新时间跟着复制过来的那几句走。 */
function finishFork(fork, copies, forkMessageId) {
  fork.forkMessageId = forkMessageId;
  fork.updatedAt = copies.reduce((latest, message) => Math.max(latest, message.at), fork.updatedAt);
  return fork;
}

/**
 * M16：从指定消息（含）之前复制出新会话，消息另编号，两边之后互不影响。
 * 轮次和细节跟着复制，时间线照旧按轮分块；成员那边是新会话，头一句话由 fork-context.mjs 带上前情。
 * mode: 'side' 是侧边会话：只带原会话最近一条压缩摘要和它之后到分叉点的全部对话，记 kind: 'side'。
 */
export function forkSession(state, input) {
  const record = isRecord(input) ? input : {};
  const source = state.sessions.find((item) => item.id === str(record['sessionId']));
  if (source === undefined) {
    return null;
  }
  const side = str(record['mode']) === 'side';
  const fromMessageId = str(record['fromMessageId']);
  const ordered = listMessages(state, { sessionId: source.id });
  const at =
    fromMessageId === ''
      ? ordered.length - 1
      : ordered.findIndex((item) => item.id === fromMessageId);
  if (at < 0 || at >= ordered.length) {
    return null;
  }
  // 侧边会话的前情先算好：分叉点在这条会话里找不到就不建会话。
  const carry = side
    ? sideForkSource(state, source, { toMessageId: fromMessageId, summary: str(record['summary']) })
    : null;
  if (side && carry === null) {
    return null;
  }
  const title = str(record['title']);
  const fork = createSession(state, {
    id: str(record['id']),
    appTitle: title === '' ? `${source.title}（${side ? '侧边' : '分叉'}）` : title,
    groupId: source.groupId,
  });
  fork.sourceSessionId = source.id;
  if (side && carry !== null) {
    fork.kind = 'side';
    return finishFork(fork, forkSideCopies(state, source, fork, carry), ordered[at]?.id ?? null);
  }
  return finishFork(
    fork,
    copyForkMessages(state, fork, source, ordered.slice(0, at + 1)),
    ordered[at]?.id ?? null,
  );
}

/**
 * M16：从调用方给的摘要新开会话，只放一条系统消息，不调模型。
 * mode: 'side' 是侧边会话：给的摘要当最近一条摘要，后面接原会话摘要之后的全部对话。
 */
export function forkSessionFromSummary(state, input) {
  const record = isRecord(input) ? input : {};
  const source = state.sessions.find((item) => item.id === str(record['sessionId']));
  if (source === undefined) {
    return null;
  }
  const side = str(record['mode']) === 'side';
  const title = str(record['title']);
  if (side) {
    const carry = sideForkSource(state, source, { summary: str(record['summary']) });
    if (carry === null) {
      return null;
    }
    const fork = createSession(state, {
      id: str(record['id']),
      appTitle: title === '' ? `${source.title}（侧边）` : title,
      groupId: source.groupId,
    });
    fork.sourceSessionId = source.id;
    fork.kind = 'side';
    return finishFork(fork, forkSideCopies(state, source, fork, carry), null);
  }
  const fork = createSession(state, {
    id: str(record['id']),
    appTitle: title === '' ? `${source.title}（摘要）` : title,
    groupId: source.groupId,
  });
  fork.sourceSessionId = source.id;
  fork.forkMessageId = null;
  // 摘要算分出来之前的话：落在新会话建成那一刻，成员头一句话会带上它。
  const message = appendMessage(state, {
    sessionId: fork.id,
    groupId: source.groupId,
    text: str(record['summary']),
    memberId: 'system',
    role: 'system',
    at: fork.createdAt,
  });
  fork.updatedAt = message.at;
  return fork;
}

/**
 * 帮手小组：把某条消息（含）之后的时间线标成已收起（rewound）。内容不删，只折叠，
 * 界面随时能展开；会话记下收起时间、这次新收起的条数和要补上下文的成员编号列表。
 * 再收起一次时只把还没标过的标上，messageId 找不到回错。
 */
export function rewindSession(state, input) {
  const record = isRecord(input) ? input : {};
  const sessionId = str(record['sessionId']);
  const session = state.sessions.find((item) => item.id === sessionId);
  if (session === undefined) {
    return { ok: false, error: 'session-not-found' };
  }
  const messageId = str(record['messageId']);
  const ordered = sortedMessages(state).filter((message) => message.sessionId === sessionId);
  const at = ordered.findIndex((item) => item.id === messageId);
  if (at < 0) {
    return { ok: false, error: 'message-not-found' };
  }
  const marked = [];
  for (let i = at; i < ordered.length; i += 1) {
    const message = ordered[i];
    if (message.rewound !== true) {
      message.rewound = true;
      marked.push(message);
    }
  }
  // 要补上下文的成员：这个会话里所有被收起消息的发话者（用户和系统消息不算），
  // 加上被收起 user 消息实际发给过的成员（点名没回话、回到一半停下的也算）。
  // 没有 to 的旧 user 消息（加这个字段之前发的）把整个群名单都算上，取法照 timeline.mjs recipientsFor。
  const pending = new Set();
  const group = state.groups.find((item) => item.id === session.groupId) ?? null;
  const roster = normalizeGroupMembers(
    Array.isArray(group?.roster) && group.roster.length > 0 ? group.roster : (group?.members ?? []),
  );
  for (const message of ordered) {
    if (message.rewound !== true) continue;
    const memberId = message.memberId;
    if (memberId !== 'user' && memberId !== 'system' && memberId !== '') {
      pending.add(memberId);
    }
    if (Array.isArray(message.to) && message.to.length > 0) {
      for (const target of message.to) {
        if (typeof target === 'string' && target !== '') pending.add(target);
      }
    } else if (memberId === 'user') {
      for (const member of roster) pending.add(member.id);
    }
  }
  session.rewoundAt = Date.now();
  session.rewoundCount = marked.length;
  session.rewindPending = [...pending];
  return { ok: true, rewoundCount: marked.length, rewindPending: [...pending], items: marked };
}

/** M16：按成员列出其说过话的会话，最近更新的排前面。 */
export function listSessionsByMember(state, memberId) {
  const id = str(memberId);
  if (id === '') {
    return [];
  }
  const ids = new Set(
    state.messages.filter((message) => message.memberId === id).map((message) => message.sessionId),
  );
  return state.sessions
    .filter((session) => ids.has(session.id))
    .sort((left, right) => right.updatedAt - left.updatedAt);
}

/** M16：按消息正文关键字搜索，命中处前后各留一小段原文。 */
export function searchHistory(state, keyword) {
  const needle = str(keyword);
  if (needle === '') {
    return [];
  }
  const folded = needle.toLowerCase();
  // 进了「最近删除」的会话不出现在搜索里。
  const trashed = new Set(
    state.sessions.filter((item) => typeof item.deletedAt === 'number').map((item) => item.id),
  );
  return sortedMessages(state)
    .filter(
      (message) => !trashed.has(message.sessionId) && message.text.toLowerCase().includes(folded),
    )
    .map((message) => {
      const text = message.text;
      const index = text.toLowerCase().indexOf(folded);
      const from = Math.max(0, index - 20);
      const to = Math.min(text.length, index + needle.length + 20);
      return {
        sessionId: message.sessionId,
        messageId: message.id,
        snippet: `${from > 0 ? '…' : ''}${text.slice(from, to)}${to < text.length ? '…' : ''}`,
      };
    });
}

/** M16：侧边提问只快照主会话到此刻的消息，不写回、不落盘。 */
export function sideQuestion(state, input) {
  const record = isRecord(input) ? input : {};
  const sessionId = str(record['sessionId'], state.activeGroupId);
  if (!(state.sideQuestions instanceof Map)) {
    state.sideQuestions = new Map();
  }
  const messages = listMessages(state, { sessionId }).map((message) => ({ ...message }));
  const entry = { sessionId, question: str(record['question']), messages, at: Date.now() };
  state.sideQuestions.set(sessionId, entry);
  return { ...entry, messageCount: messages.length };
}

/** M16：清掉侧边提问在内存里的快照；不给会话号就全清，返回清掉的个数。 */
export function closeSideQuestion(state, sessionId) {
  if (!(state.sideQuestions instanceof Map)) {
    state.sideQuestions = new Map();
    return 0;
  }
  if (sessionId === undefined || str(sessionId) === '') {
    const count = state.sideQuestions.size;
    state.sideQuestions.clear();
    return count;
  }
  return state.sideQuestions.delete(str(sessionId)) ? 1 : 0;
}

/** 侧边会话捎话队列：按原会话号攒着，原会话这一轮跑完再送进去。和侧边快照一样是临时状态，不落盘。 */
function relayQueues(state) {
  if (!(state.relayQueues instanceof Map)) {
    state.relayQueues = new Map();
  }
  return state.relayQueues;
}

/**
 * 侧边会话往 sourceSessionId 指向的原会话捎一句话：原会话在跑时先排队，跑完这一轮再收进去。
 * 只认 kind: 'side' 的会话，方向只有侧边 → 原会话；正文注明是哪条侧边会话捎来的。
 */
export function relayToSource(state, input) {
  const record = isRecord(input) ? input : {};
  const sideSessionId = str(record['sessionId']);
  const side = state.sessions.find((item) => item.id === sideSessionId);
  if (side === undefined || side.kind !== 'side' || str(side.sourceSessionId) === '') {
    return { ok: false, error: 'not-side-session' };
  }
  const body = str(record['text']).trim();
  if (body === '') {
    return { ok: false, error: 'empty-text' };
  }
  const sourceSessionId = str(side.sourceSessionId);
  if (!state.sessions.some((item) => item.id === sourceSessionId)) {
    return { ok: false, error: 'source-not-found' };
  }
  const label = str(side.title, '') || str(side.appTitle, '') || sideSessionId;
  const item = {
    id: str(record['id'], nextId('relay')),
    sideSessionId,
    sourceSessionId,
    text: `来自侧边会话「${label}」（${sideSessionId}）：${body}`,
    memberIds: Array.isArray(record['memberIds'])
      ? record['memberIds'].filter((value) => typeof value === 'string' && value !== '')
      : [],
    at: number(record['at'], Date.now()),
  };
  const queues = relayQueues(state);
  queues.set(sourceSessionId, [...(queues.get(sourceSessionId) ?? []), item]);
  return { ok: true, relay: { ...item } };
}

/** 原会话攒着的捎话，先捎的在前；只查看不拿走，发出去了再由 dropRelays 清掉。 */
export function relayEntries(state, sourceSessionId) {
  return [...(relayQueues(state).get(str(sourceSessionId)) ?? [])];
}

/** 捎话已经送进原会话，把攒着的那份清掉。 */
export function dropRelays(state, sourceSessionId) {
  relayQueues(state).delete(str(sourceSessionId));
}

export function pageMessages(state, options = {}) {
  const record = isRecord(options) ? options : {};
  const sessionId = str(record['sessionId']);
  const cursor = str(record['cursor']);
  let rows = sortedMessages(state);
  if (sessionId !== '') {
    rows = rows.filter((message) => message.sessionId === sessionId);
  }
  const hasCursor = cursor !== '';
  const page = (hasCursor ? rows.filter((message) => messageRank(message) < cursor) : rows).slice(
    -PAGE_SIZE,
  );
  const summary = {
    count: page.length,
    total: rows.length,
    from: page[0]?.id ?? null,
    to: page.at(-1)?.id ?? null,
  };
  return {
    // 请求带的游标原样带回：前端靠它分清这是往上翻到的一页，还是重开会话时要的最新一页
    cursor,
    messages: page.map((message) => ({ ...message, content: message.text })),
    nextCursor: page.length > 0 ? messageRank(page[0]) : null,
    hasMore: hasCursor
      ? rows.filter((message) => messageRank(message) < cursor).length > page.length
      : rows.length > page.length,
    summary,
  };
}

export function upsertInbox(state, input) {
  const record = isRecord(input) ? input : {};
  const kind = ACTIVITY_STATES.includes(str(record['kind'])) ? str(record['kind']) : 'unread';
  const entry = {
    id: str(record['id'], nextId('inbox')),
    sessionId: str(record['sessionId'], 'idle'),
    groupId: str(record['groupId'], state.activeGroupId),
    memberId: str(record['memberId'], 'fake-member'),
    kind,
    reason: str(record['reason'], kind),
    message: str(record['message'], ''),
    read: false,
    at: number(record['at'], Date.now()),
  };
  const existing = state.inbox.find(
    (item) =>
      item.sessionId === entry.sessionId &&
      item.memberId === entry.memberId &&
      item.kind === entry.kind,
  );
  if (existing !== undefined) {
    Object.assign(existing, entry, { id: existing.id, read: false });
    return existing;
  }
  state.inbox.push(entry);
  return entry;
}

export function markInboxRead(state, ids) {
  const wanted = Array.isArray(ids)
    ? new Set(ids.filter((item) => typeof item === 'string'))
    : null;
  let count = 0;
  for (const entry of state.inbox) {
    if (entry.read) {
      continue;
    }
    if (wanted === null || wanted.has(entry.id) || wanted.has(entry.sessionId)) {
      entry.read = true;
      count += 1;
    }
  }
  return count;
}

export function viewInbox(state) {
  return state.inbox.filter((entry) => !entry.read).sort((left, right) => left.at - right.at);
}

export function recordUsage(state, input) {
  const record = isRecord(input) ? input : {};
  const day = str(
    record['day'],
    new Date(number(record['at'], Date.now())).toISOString().slice(0, 10),
  );
  const memberId = str(record['memberId'], 'fake-member');
  // 成员没报 token 数就记「没报」、数留空，不拿 0 充数：界面照这个写「没报 token 数」，不出 0%
  const used = record['used'];
  const size = record['size'];
  const tokenReported =
    record['tokenReported'] !== false &&
    typeof used === 'number' &&
    Number.isFinite(used) &&
    typeof size === 'number' &&
    Number.isFinite(size) &&
    size > 0;
  const sessionId = str(record['sessionId']);
  const entry = {
    day,
    memberId,
    sessionId,
    used: tokenReported ? used : null,
    size: tokenReported ? size : null,
    cost: typeof record['cost'] === 'number' ? record['cost'] : null,
    currency: str(record['currency'], ''),
    estimated: record['estimated'] === true,
    tokenReported,
    at: number(record['at'], Date.now()),
  };
  const existing = state.usage.find(
    (row) => row.day === day && row.memberId === memberId && str(row['sessionId']) === sessionId,
  );
  if (existing !== undefined) {
    Object.assign(existing, entry);
    return existing;
  }
  state.usage.push(entry);
  return entry;
}

/** 会话环境：acp-driver 发来的 session/env，按成员+会话号各存一份；env 另留每个成员最新一份给状态栏。 */
export function recordSessionEnv(state, input) {
  const record = isRecord(input) ? input : {};
  const memberId = str(record['memberId']);
  if (memberId === '') return null;
  const entry = {
    sessionId: str(record['sessionId']),
    cwd: str(record['cwd']),
    model: str(record['model']),
    permissionMode: str(record['permissionMode']),
    at: number(record['at'], Date.now()),
  };
  if (!isRecord(state.env)) state.env = {};
  if (!isRecord(state.envBySession)) state.envBySession = {};
  state.env[memberId] = entry;
  if (entry.sessionId !== '') {
    const sessions = isRecord(state.envBySession[memberId]) ? state.envBySession[memberId] : {};
    sessions[entry.sessionId] = entry;
    state.envBySession[memberId] = sessions;
  }
  return entry;
}

export function recordCompaction(state, input) {
  const record = isRecord(input) ? input : {};
  const entry = {
    id: str(record['id'], str(record['compactionId'], nextId('compact'))),
    sessionId: str(record['sessionId'], 'idle'),
    memberId: str(record['memberId'], 'fake-member'),
    status: str(record['status'], 'completed'),
    summary: str(record['summary']),
    at: number(record['at'], Date.now()),
  };
  state.context.push(entry);
  return entry;
}

export function usageView(state) {
  const byMember = {};
  const bySession = {};
  for (const row of state.usage) {
    const usage = {
      used: row.used,
      size: row.size,
      cost: row.cost,
      currency: row.currency ?? '',
      estimated: row.estimated === true,
      tokenReported: row.tokenReported !== false,
    };
    byMember[row.memberId] = usage;
    const sessionId = str(row['sessionId']);
    if (sessionId !== '') {
      if (!isRecord(bySession[row.memberId])) bySession[row.memberId] = {};
      bySession[row.memberId][sessionId] = { ...usage, day: row.day };
    }
  }
  return {
    byMember,
    bySession,
    byDay: state.usage.map((row) => ({ ...row })),
    context: state.context.map((row) => ({ ...row })),
  };
}

/** 预览窗格只认一个实例：多次 open 换源，不 new 第二个，也不崩。 */
export function openPreview(state, input) {
  const record = isRecord(input) ? input : {};
  if (state.previews.instanceId === '') {
    state.previews.instanceId = str(record['instanceId'], 'preview-instance-1');
  }
  const source = {
    id: str(record['id'], nextId('preview')),
    type: str(record['type'], 'html'),
    name: str(record['name'], '预览'),
    reference: str(record['reference'], ''),
    // 哪来的会话就记下：会话删掉时连它的预览来源一起清。
    sessionId: str(record['sessionId']),
    at: number(record['at'], Date.now()),
  };
  state.previews.sources.push(source);
  state.previews.opens += 1;
  return { instanceId: state.previews.instanceId, source, opens: state.previews.opens };
}

export function previewView(state) {
  return {
    instanceId: state.previews.instanceId,
    opens: state.previews.opens,
    sources: state.previews.sources.map((source) => ({ ...source })),
  };
}

export function uploadAvatar(state, input) {
  const verdict = validateAvatarUpload(input);
  if (!verdict.ok) {
    return { ok: false, error: verdict.error };
  }
  const record = isRecord(input) ? input : {};
  const reference = str(record['reference']);
  if (reference === '') {
    return { ok: false, error: '头像引用不能为空' };
  }
  const avatar = setAvatar(state.avatars, {
    kind: verdict.kind,
    id: verdict.id,
    name: str(record['name'], '头像'),
    reference,
    mimeType: verdict.mime,
    bytes: record['bytes'].byteLength,
    updatedAt: Date.now(),
  });
  return { ok: true, avatar };
}

export function avatarView(state, kind, id) {
  return getAvatar(state.avatars, kind, id);
}

function memberPauseMap(state) {
  if (!(state.memberPauses instanceof Map)) {
    state.memberPauses = new Map();
  }
  return state.memberPauses;
}

export function isMemberPaused(state, memberId) {
  return memberPauseMap(state).has(memberId);
}

function otherMembersRunning(state, memberId) {
  // 每个会话一份「成员 → 还压着几句」，回完的已经删掉，剩下的键就是在回话的
  const perSession = state.running instanceof Map ? [...state.running.values()] : [];
  return perSession.some((counts) =>
    [...counts.keys()].some((runningId) => runningId !== memberId),
  );
}

export function beginMemberPause(state, memberId, now = Date.now()) {
  if (memberId === '') {
    return null;
  }
  const pauses = memberPauseMap(state);
  const previous = pauses.get(memberId);
  if (previous !== undefined) {
    return { ...previous, alreadyPaused: true };
  }
  const pause = {
    memberId,
    startedAt: now,
    stoppedRounds: 0,
    blockedPrompts: 0,
    // 暂停那会儿有没有别的成员在跑，恢复文案要按当时的实情说。
    othersRunning: otherMembersRunning(state, memberId),
  };
  pauses.set(memberId, pause);
  return { ...pause, alreadyPaused: false };
}

export function recordMemberPauseStop(state, memberId) {
  const pause = memberPauseMap(state).get(memberId);
  if (pause !== undefined) {
    pause.stoppedRounds += 1;
  }
}

export function recordMemberPauseBlocked(state, memberId) {
  const pause = memberPauseMap(state).get(memberId);
  if (pause !== undefined) {
    pause.blockedPrompts += 1;
  }
}

// 文案照规格原样写；「N 分钟」「N 条」整体不拆行由界面上的不换行元素保证。
function pauseDurationText(durationMs) {
  if (durationMs < 60_000) {
    return '不到 1 分钟';
  }
  // 数字两侧留半角空格：模板里的「停了」紧贴本函数返回值，这里补前导空格。
  return ` ${Math.max(1, Math.floor(durationMs / 60_000))} 分钟`;
}

// 恢复提示、分出去的会话带的前情要写成员名；名册里没有就退回 memberId，不把 id 之外的信息塞进文案。
export function memberLabelOf(state, memberId) {
  // 和左栏同一套优先顺序：注册报名册的名字优先，其次群名单，最后才退回编号。
  for (const member of Array.isArray(state.availableMembers) ? state.availableMembers : []) {
    if (member.id === memberId && str(member.label) !== '') {
      return str(member.label);
    }
  }
  for (const group of state.groups) {
    const member = group.roster.find((item) => item.id === memberId);
    if (member !== undefined && str(member.label) !== '') {
      return str(member.label);
    }
  }
  return memberId;
}

export function endMemberPause(state, memberId, now = Date.now()) {
  const pause = memberPauseMap(state).get(memberId);
  if (pause === undefined) {
    return null;
  }
  const durationMs = Math.max(0, now - pause.startedAt);
  memberPauseMap(state).delete(memberId);
  // 文案按规格：{成员名}已恢复，停了 N 分钟；停时那一轮在不在、期间拦下几条，用 U14a 记下的数。
  let message = `${memberLabelOf(state, memberId)}已恢复，停了${pauseDurationText(durationMs)}`;
  if (pause.stoppedRounds > 0) {
    message += '。暂停时那一轮没回完';
  }
  if (pause.blockedPrompts > 0) {
    message += `${pause.stoppedRounds > 0 ? '，' : '。'}等着的 ${pause.blockedPrompts} 条现在发给它`;
  }
  message += '。';
  state.noticeSeq += 1;
  state.memberNotice = { id: state.noticeSeq, text: message };
  return {
    durationMs,
    stoppedRounds: pause.stoppedRounds,
    blockedPrompts: pause.blockedPrompts,
    message,
  };
}

export function viewState(state, sessionId = state.activeGroupId) {
  return {
    sessionId,
    groups: state.groups.map((group) => ({
      ...group,
      roles: [...group.roles],
      members: [...group.members],
      roster: Array.isArray(group.roster) ? group.roster.map((member) => ({ ...member })) : [],
    })),
    activeGroupId: state.activeGroupId,
    sessions: state.sessions.map((session) => ({ ...session })),
    // 状态每次变化都会整份推给界面，这里只给最新一页：8000 条消息的会话带整份有 1.4MB。
    // 整份消息只在 listMessages 命令的回包里返回。
    page: pageMessages(state, { sessionId }),
    inbox: viewInbox(state),
    usage: usageView(state),
    env: Object.fromEntries(
      Object.entries(isRecord(state.env) ? state.env : {}).map(([id, value]) => [id, { ...value }]),
    ),
    /** 右栏「对话概览」按当前会话号取：成员编号 → 会话号 → 那一段的环境。 */
    envBySession: Object.fromEntries(
      Object.entries(isRecord(state.envBySession) ? state.envBySession : {}).map(
        ([memberId, sessions]) => [
          memberId,
          Object.fromEntries(
            Object.entries(isRecord(sessions) ? sessions : {}).map(([sessionId, value]) => [
              sessionId,
              { ...value },
            ]),
          ),
        ],
      ),
    ),
    preview: previewView(state),
    memberPauses: [...memberPauseMap(state).values()].map((pause) => ({ ...pause })),
    allPaused: state.allPaused === true,
    availableMembers: Array.isArray(state.availableMembers)
      ? state.availableMembers.map((member) => ({ ...member }))
      : [],
    memberNotice: state.memberNotice === null ? null : { ...state.memberNotice },
    defaultAvatarIcons: { ...DEFAULT_AVATAR_ICONS },
  };
}
