/**
 * 群聊时间线（O2）：把成员一路推来的 member/update 归并成时间线条目，并管「发给谁、谁还在回话」。
 *
 * - 同一成员同一轮的文字分片并成一条回复（思考同理），回复边生成边长；
 * - 同一次工具调用按 toolCallId 并成一条，状态、输出、审批进度跟着更新；
 * - 计划和用量每轮只留最新一条；配置与压缩各记一条；成员启动时报的可用命令清单不进时间线。
 *
 * 纯逻辑：不发事件、不碰文件，服务端拿返回的条目去推增量。
 */
import { appendMessage, createSession, isMemberPaused } from './state.mjs';
import { normalizeGroupMembers, resolveMentions } from './mentions.mjs';

const TEXT_ROLES = new Set(['message', 'thought']);
const PER_ROUND_ROLES = new Set(['plan', 'usage']);
/** 每轮都报、对人没用的配置推送，不进时间线。 */
const SILENT_CONFIG_UPDATES = new Set(['available_commands_update']);
/** 成员这几类条目算「回过话」，没点名时默认接着找它。 */
const REPLY_ROLES = new Set(['message', 'thought', 'tool_call', 'plan']);

function isRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function str(value, fallback = '') {
  return typeof value === 'string' && value !== '' ? value : fallback;
}

function number(value, fallback = 0) {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

function parseDetail(text) {
  try {
    const parsed = JSON.parse(text);
    return isRecord(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

/** 群聊里一句话发给某个成员时，驱动那边的会话编号：同一群会话里每个成员各占一条。 */
export function memberSessionKey(conversationId, memberId) {
  return `${conversationId}~${memberId}`;
}

function runningMap(state) {
  if (!(state.running instanceof Map)) {
    state.running = new Map();
  }
  return state.running;
}

/** 这个群会话里还在回话的成员编号（发出去还没收到完成或停止的）。 */
export function runningMembers(state, sessionId) {
  return [...(runningMap(state).get(sessionId)?.keys() ?? [])];
}

/**
 * 这个成员在这个群会话里用过的最大轮次。驱动每次起成员都从 0 数，发话时带上它，
 * 让驱动接着往后数：重启应用后的新回话不会跟库里的旧轮次撞号、并进旧块。
 */
export function lastRound(state, sessionId, memberId) {
  let max = 0;
  for (const item of state.messages) {
    if (item.sessionId === sessionId && item.memberId === memberId) {
      max = Math.max(max, number(item.round));
    }
  }
  return max;
}

/**
 * 发出去一句记一笔：同一成员手上可能压着好几句（Ctrl+回车不排队，成员按到达顺序一句句回），
 * 回完或停下一句减一笔，减到 0 才算回完，排着的话这时才接着发。
 */
export function markRunning(state, sessionId, memberIds) {
  const map = runningMap(state);
  const counts = map.get(sessionId) ?? new Map();
  for (const memberId of memberIds) {
    counts.set(memberId, (counts.get(memberId) ?? 0) + 1);
  }
  map.set(sessionId, counts);
}

let askSeq = 0;
function nextAskId() {
  askSeq += 1;
  return `ask-${Date.now().toString(36)}-${askSeq.toString(36)}`;
}

/** 成员 → 当前这一轮回答对应的 askId（一问多答）；按会话+成员存，单独点名时清掉。 */
function askIdMap(state) {
  if (!(state.askByMember instanceof Map)) {
    state.askByMember = new Map();
  }
  return state.askByMember;
}

function askKey(sessionId, memberId) {
  return `${sessionId}|${memberId}`;
}

function findLast(state, predicate) {
  for (let index = state.messages.length - 1; index >= 0; index -= 1) {
    const item = state.messages[index];
    if (predicate(item)) {
      return item;
    }
  }
  return null;
}

function touch(state, item, at) {
  item.updatedAt = at;
  const session = state.sessions.find((entry) => entry.id === item.sessionId);
  if (session !== undefined) {
    session.updatedAt = Math.max(session.updatedAt, at);
  }
}

function groupOf(state, sessionId) {
  return state.sessions.find((entry) => entry.id === sessionId)?.groupId ?? state.activeGroupId;
}

/** ACP 的 tool_call_update 只带变了的字段；content 和 locations 按规范整份替换。 */
function mergeToolCall(previous, update) {
  const merged = { ...previous };
  for (const [key, value] of Object.entries(update)) {
    if (key === 'sessionUpdate' || value === undefined || value === null) {
      continue;
    }
    merged[key] = value;
  }
  return merged;
}

function toolTitle(detail) {
  const rawInput = isRecord(detail['rawInput']) ? detail['rawInput'] : {};
  return (
    str(detail['title']) || str(rawInput['description']) || str(rawInput['command']) || '工具调用'
  );
}

function planEntries(detail) {
  if (Array.isArray(detail['entries'])) {
    return detail['entries'];
  }
  return Array.isArray(detail['plan']) ? detail['plan'] : [];
}

function summaryOf(kind, detail, rawText) {
  if (kind === 'plan') {
    return `计划 ${planEntries(detail).length} 步`;
  }
  if (kind === 'usage') {
    return `对话容量 ${number(detail['used'])}/${number(detail['size'])}`;
  }
  if (kind === 'compaction') {
    return str(detail['summary'], '对话容量已压缩');
  }
  const update = str(detail['sessionUpdate']);
  if (update === 'current_mode_update') {
    return `切换到「${modeLabel(detail['currentModeId'])}」模式`;
  }
  if (update === 'mode_update') {
    return `工作模式：${modeLabel(detail['mode'])}`;
  }
  if (update !== '') {
    return '成员配置已更新';
  }
  return rawText;
}

const MODE_LABELS = Object.freeze({
  normal: '普通',
  plan: '计划',
  acceptEdits: '允许改文件',
  default: '默认',
});

/** 界面上不露模式原始取值；没认出来的只说「自定义」。配置里存的仍是原值。 */
function modeLabel(value) {
  const key = typeof value === 'string' ? value : '';
  return MODE_LABELS[key] ?? '自定义';
}

function newItem(state, base, role, text, extra) {
  const item = appendMessage(state, { ...base, role, text });
  const askId =
    role === 'message' ? askIdMap(state).get(askKey(base.sessionId, base.memberId)) : undefined;
  Object.assign(item, {
    round: base.round,
    updatedAt: base.at,
    ...(askId === undefined ? {} : { askId }),
    ...extra,
  });
  return item;
}

/**
 * 归并一条 member/update，返回新建或改动的条目；不该进时间线的返回 null。
 * 群会话编号取 conversationId，没有时退回 ACP 会话号（不经群聊发起的老路子）。
 */
export function applyMemberUpdate(state, input, now = Date.now()) {
  const record = isRecord(input) ? input : {};
  const sessionId = str(record['conversationId']) || str(record['sessionId'], 'idle');
  const memberId = str(record['memberId'], 'fake-member');
  const kind = str(record['kind'], 'message');
  const round = number(record['round']);
  const text = typeof record['text'] === 'string' ? record['text'] : '';
  const base = {
    sessionId,
    groupId: str(record['groupId'], groupOf(state, sessionId)),
    memberId,
    round,
    at: now,
  };

  if (TEXT_ROLES.has(kind)) {
    if (text === '') {
      return null;
    }
    const last = findLast(
      state,
      (item) => item.sessionId === sessionId && item.memberId === memberId,
    );
    // 同轮的分片按轮次并，不看 streaming：重启后读回的半截消息 streaming 已是 false，
    // 靠这个标记会并不上，同轮续写就会裂成两条半截消息。
    if (last !== null && last.role === kind && last.round === round) {
      last.text += text;
      touch(state, last, now);
      return last;
    }
    return newItem(state, base, kind, text, { streaming: true });
  }

  const detail = parseDetail(text);
  if (kind === 'tool_call') {
    const toolCallId = str(detail['toolCallId']);
    const existing =
      toolCallId === ''
        ? null
        : findLast(
            state,
            (item) =>
              item.role === 'tool_call' &&
              item.sessionId === sessionId &&
              item.memberId === memberId &&
              item.detail?.toolCallId === toolCallId,
          );
    if (existing !== null) {
      existing.detail = mergeToolCall(existing.detail, detail);
      existing.text = toolTitle(existing.detail);
      touch(state, existing, now);
      return existing;
    }
    const merged = mergeToolCall({}, detail);
    return newItem(state, base, 'tool_call', toolTitle(merged), { detail: merged });
  }

  if (PER_ROUND_ROLES.has(kind)) {
    const existing = findLast(
      state,
      (item) =>
        item.role === kind &&
        item.sessionId === sessionId &&
        item.memberId === memberId &&
        item.round === round,
    );
    if (existing !== null) {
      existing.detail = detail;
      existing.text = summaryOf(kind, detail, text);
      touch(state, existing, now);
      return existing;
    }
    return newItem(state, base, kind, summaryOf(kind, detail, text), { detail });
  }

  if (SILENT_CONFIG_UPDATES.has(str(detail['sessionUpdate']))) {
    return null;
  }
  return newItem(state, base, kind, summaryOf(kind, detail, text), { detail });
}

/** 成员这一轮完成或停下：它在这个会话里还在长的条目定稿，并从「在回话」里拿掉。 */
export function finishMemberTurn(state, input) {
  const record = isRecord(input) ? input : {};
  const sessionId = str(record['conversationId']) || str(record['sessionId'], 'idle');
  const memberId = str(record['memberId'], 'fake-member');
  const changed = state.messages.filter(
    (item) => item.sessionId === sessionId && item.memberId === memberId && item.streaming === true,
  );
  for (const item of changed) {
    item.streaming = false;
  }
  const map = runningMap(state);
  if (str(record['memberId']) === '') {
    // 取不到成员号：认不出是哪一位回完的，这个会话的在回话整份清掉，别让它一直挡着排队。
    map.delete(sessionId);
    return { sessionId, items: changed };
  }
  const counts = map.get(sessionId);
  const left = (counts?.get(memberId) ?? 0) - 1;
  if (left > 0) {
    counts?.set(memberId, left);
  } else {
    counts?.delete(memberId);
  }
  if (counts !== undefined && counts.size === 0) {
    // 一笔都不剩就整份拿掉：空的会话别再挂在「在回话」里。
    map.delete(sessionId);
  }
  return { sessionId, items: changed };
}

/** 名册去重：同一编号只留先出现的那份，群里的名单压过在册名单。 */
function mergedMembers(...lists) {
  const seen = new Set();
  const result = [];
  for (const list of lists) {
    for (const member of list) {
      if (seen.has(member.id)) continue;
      seen.add(member.id);
      result.push(member);
    }
  }
  return result;
}

/** 被移出这个群的成员：点名点到他也不自动拉回群，发给这个群的话不再发给他。 */
function removedMembersOf(group) {
  return new Set(group !== null && Array.isArray(group.removedMembers) ? group.removedMembers : []);
}

/** 点名认出的在册成员拉进群：编号表和群名单都补上，已存在的和被移出的不动。 */
function joinGroup(group, members) {
  if (group === null) return;
  const known = new Set([
    ...(Array.isArray(group.members) ? group.members : []),
    ...(Array.isArray(group.roster) ? group.roster.map((member) => member.id) : []),
    ...removedMembersOf(group),
  ]);
  for (const member of members) {
    if (known.has(member.id)) continue;
    known.add(member.id);
    if (!Array.isArray(group.members)) group.members = [];
    if (!Array.isArray(group.roster)) group.roster = [];
    group.members.push(member.id);
    group.roster.push(member);
  }
}

/** 收件人：点名 → 调用方给的 → 分工规则的默认成员（在岗）→ 上一个回话的 → 群里第一个成员。 */
export function recipientsFor(state, input) {
  const record = isRecord(input) ? input : {};
  const sessionId = str(record['sessionId']);
  const text = typeof record['text'] === 'string' ? record['text'] : '';
  const group =
    state.groups.find((item) => item.id === str(record['groupId'])) ??
    state.groups.find((item) => item.id === state.activeGroupId) ??
    null;
  const roster = normalizeGroupMembers(
    Array.isArray(group?.roster) && group.roster.length > 0 ? group.roster : (group?.members ?? []),
  );
  const registered = normalizeGroupMembers(
    Array.isArray(state.availableMembers) ? state.availableMembers : [],
  );
  const byId = new Map(registered.map((member) => [member.id, member]));
  // 默认派活只看在岗的：注册表里明确离线、或被单独暂停的跳过；没报到的按空闲算，不误伤。
  const onDuty = (id) => byId.get(id)?.status !== 'offline' && !isMemberPaused(state, id);
  const parsed = resolveMentions(text, mergedMembers(roster, registered));
  const unresolved = parsed.unresolved ?? [];
  // 移出过的人：点名、默认成员、调用方给的名单里都不再算收件人。
  const removed = removedMembersOf(group);
  if (parsed.memberIds.length > 0) {
    const joining = parsed.memberIds
      .map((id) => byId.get(id))
      .filter((member) => member !== undefined);
    joinGroup(group, joining);
    // 只留当前在册成员：群里名册里有、且没下线的才发；注册表里已下线的不再发。
    const inGroup =
      group === null
        ? null
        : new Set([
            ...(Array.isArray(group.members) ? group.members : []),
            ...(Array.isArray(group.roster) ? group.roster.map((member) => member.id) : []),
          ]);
    return {
      memberIds: parsed.memberIds.filter(
        (id) => (inGroup === null || inGroup.has(id)) && byId.get(id)?.status !== 'offline',
      ),
      text: parsed.text,
      unresolved,
    };
  }
  const explicit = Array.isArray(record['memberIds'])
    ? record['memberIds'].filter((item) => typeof item === 'string' && item !== '')
    : [];
  if (explicit.length > 0) {
    return {
      memberIds: [...new Set(explicit.filter((id) => !removed.has(id)))],
      text: parsed.text,
      unresolved,
    };
  }
  // 没点名、也没指定成员：把分工规则里的默认成员当成点名，照点名的做法拉进群。
  const target = str(record['chatDefaultTarget']);
  if (target !== '') {
    const joining = resolveMentions(`@${target}`, mergedMembers(roster, registered))
      .memberIds.map((id) => byId.get(id))
      .filter(
        (member) =>
          member !== undefined &&
          member.status !== 'offline' &&
          !removed.has(member.id) &&
          !isMemberPaused(state, member.id),
      );
    // 默认成员不在岗才往下退，不硬拉不认识或已离线的人。
    if (joining.length > 0) {
      joinGroup(group, joining);
      return { memberIds: joining.map((member) => member.id), text: parsed.text, unresolved };
    }
  }
  const last = findLast(
    state,
    (item) =>
      item.sessionId === sessionId && REPLY_ROLES.has(item.role) && item.memberId !== 'user',
  );
  // 上一位回过话的要是移出群、离线或暂停了，不再发给他，接着往下退。
  if (last !== null && !removed.has(last.memberId) && onDuty(last.memberId)) {
    return { memberIds: [last.memberId], text: parsed.text, unresolved };
  }
  // 退到群里第一个在岗的；没人在岗就照旧返回空。
  const firstOnDuty = roster.find((member) => onDuty(member.id));
  return {
    memberIds: firstOnDuty !== undefined ? [firstOnDuty.id] : [],
    text: parsed.text,
    unresolved,
  };
}

/**
 * 用户在输入框发一句话：没有会话就按这句话新开一个；记下用户这条，算出发给谁。
 * 返回 null 表示没有可发的正文或没有收件人，调用方据此提示，不发命令。
 */
export function sendMessage(state, input, now = Date.now()) {
  const record = isRecord(input) ? input : {};
  const text = typeof record['text'] === 'string' ? record['text'].trim() : '';
  if (text === '') {
    return null;
  }
  const existing = state.sessions.find((item) => item.id === str(record['sessionId'])) ?? null;
  const groupId = existing?.groupId ?? str(record['groupId'], state.activeGroupId);
  const recipients = recipientsFor(state, {
    sessionId: existing?.id ?? '',
    groupId,
    text,
    memberIds: record['memberIds'],
    chatDefaultTarget: record['chatDefaultTarget'],
  });
  // 认不出的点名当场退回，不记这条、也不悄悄改派给默认成员。
  if (recipients.unresolved !== undefined && recipients.unresolved.length > 0) {
    return { error: '认不出 ' + recipients.unresolved.join('、') };
  }
  if (recipients.memberIds.length === 0 || recipients.text === '') {
    return null;
  }
  // 暂停判断只留在 driver；这里把原收件人完整交出去，暂停时由 driver 按序存起来。
  const memberIds = recipients.memberIds;
  const session =
    existing ??
    createSession(state, {
      ...(str(record['sessionId']) === '' ? {} : { id: str(record['sessionId']) }),
      groupId,
      text,
      createdAt: now,
    });
  const message = appendMessage(state, {
    sessionId: session.id,
    groupId: session.groupId,
    text,
    memberId: 'user',
    role: 'user',
    at: now,
  });
  message.updatedAt = now;
  // 帮手小组：记下这句实际发给的成员，收起时给点名没回话的也补上下文。
  message.to = [...memberIds];
  const askId = memberIds.length > 1 ? nextAskId() : '';
  const askMap = askIdMap(state);
  for (const memberId of memberIds) {
    if (askId === '') {
      askMap.delete(askKey(session.id, memberId));
    } else {
      askMap.set(askKey(session.id, memberId), askId);
    }
  }
  message.detail = {
    to: memberIds,
    ...(askId === '' ? {} : { askId }),
    ...(memberIds.length === 0 ? { paused: recipients.memberIds } : {}),
    ...(isRecord(record['replyTo']) ? { replyTo: record['replyTo'] } : {}),
  };
  markRunning(
    state,
    session.id,
    memberIds.filter((memberId) => state.allPaused !== true && !isMemberPaused(state, memberId)),
  );
  return { session, message, memberIds, text: recipients.text, ...(askId === '' ? {} : { askId }) };
}

/** 审批卡对应的那次工具调用：拒绝时把理由发回给提这件事的成员要用。 */
export function approvalItem(state, approvalId) {
  const id = str(approvalId);
  if (id === '') {
    return null;
  }
  return findLast(state, (item) => item.role === 'tool_call' && item.detail?.approvalId === id);
}

/**
 * 成员这一轮出错：在时间线里留一行说清原因和下一步，收件箱另由服务照旧记。
 * model 类的错多带 settingTarget，界面据此给「去设置 > 模型服务」的按钮。
 */
export function appendMemberError(state, input) {
  const record = isRecord(input) ? input : {};
  const memberId = str(record['memberId']);
  const detail = { memberId };
  if (record['model'] === true) {
    detail.settingTarget = 'models.services';
  }
  const message = appendMessage(state, {
    sessionId: str(record['sessionId']),
    groupId: str(record['groupId']),
    text: str(record['text']),
    memberId,
    role: 'member_error',
    at: number(record['at'], Date.now()),
    detail,
  });
  message.updatedAt = message.at;
  return message;
}
