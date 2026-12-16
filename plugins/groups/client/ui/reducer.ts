/**
 * 群工作区的数据层（纯函数，单测直接测）：收群状态和时间线增量两类事件，归并成界面要画的状态。
 */
import {
  type ApprovalCard,
  type Attachment,
  type ComposerDraft,
  asDict,
  count,
  type Dict,
  EMPTY_TIMELINE,
  list,
  text,
  type TimelineItem,
  type TimelineState,
  type MemberPause,
  type MemberPauseNotice,
  type MessageMatch,
  type QueuedMessage,
  type WorkspaceData,
} from '@host';
import { parseGroup, parseItem, parseMember, parseSession } from './parse';

export function compareItems(left: TimelineItem, right: TimelineItem): number {
  return left.at - right.at || left.seq - right.seq || left.id.localeCompare(right.id);
}

/**
 * 同一毫秒的两份同编号条目，后到的这份要不要盖掉手上的：后到的还在流式里时，
 * 手上那份已经写完、或者正文更长，就留手上的（全量快照和增量同一毫秒到，短版本后到会让文字往回缩）。
 */
function keepsCurrent(previous: TimelineItem, incoming: TimelineItem): boolean {
  if (incoming.updatedAt !== previous.updatedAt || !incoming.streaming) return false;
  return !previous.streaming || previous.text.length > incoming.text.length;
}

/** 新到的条目并进已有的：同编号取更新的那份，整体按发生先后排。 */
export function mergeItems(
  current: readonly TimelineItem[],
  incoming: readonly TimelineItem[],
): readonly TimelineItem[] {
  if (incoming.length === 0) {
    return current;
  }
  const byId = new Map(current.map((item) => [item.id, item]));
  for (const item of incoming) {
    const previous = byId.get(item.id);
    if (
      previous === undefined ||
      (item.updatedAt >= previous.updatedAt && !keepsCurrent(previous, item))
    ) {
      byId.set(item.id, item);
    }
  }
  return [...byId.values()].sort(compareItems);
}

function strings(value: unknown): readonly string[] {
  return list(value).filter((item): item is string => typeof item === 'string');
}

function items(value: unknown): readonly TimelineItem[] {
  return list(value)
    .map(parseItem)
    .filter((item): item is TimelineItem => item !== null);
}

/** 排队等发的话：只认带编号的。 */
function queued(value: unknown): readonly QueuedMessage[] {
  return list(value)
    .map(asDict)
    .map((item) => ({ id: text(item['id']), text: text(item['text']) }))
    .filter((item) => item.id !== '');
}

/** 草稿里的附件：只认带名字的；拿不到位置的也留着，输入框照旧标红。 */
function attachments(value: unknown): readonly Attachment[] {
  return list(value)
    .map(asDict)
    .filter((item) => text(item['name']) !== '')
    .map((item) => ({
      name: text(item['name']),
      path: text(item['path']),
      ...(typeof item['size'] === 'number' ? { size: item['size'] } : {}),
    }));
}

/**
 * 后端存着的草稿只填界面还没见过的键：界面里的那份更新（你可能刚打了字、后端还没收到），不能被盖掉。
 */
function mergeDrafts(
  held: Readonly<Record<string, ComposerDraft>>,
  value: unknown,
): Readonly<Record<string, ComposerDraft>> {
  const incoming = Object.entries(asDict(value)).filter(([key]) => key !== '' && !(key in held));
  if (incoming.length === 0) return held;
  const next = { ...held };
  for (const [key, raw] of incoming) {
    const draft = asDict(raw);
    next[key] = { text: text(draft['text']), attachments: attachments(draft['attachments']) };
  }
  return next;
}

/** 全文搜索命中的句子：对话号和消息号都要有。 */
function messageMatches(value: unknown): readonly MessageMatch[] {
  return list(value)
    .map(asDict)
    .map((item) => {
      const start = item['matchStart'];
      const end = item['matchEnd'];
      const hasRange =
        typeof start === 'number' && typeof end === 'number' && start >= 0 && end > start;
      return {
        sessionId: text(item['sessionId']),
        messageId: text(item['messageId']),
        snippet: text(item['snippet']),
        ...(hasRange ? { matchStart: start, matchEnd: end } : {}),
        ...(typeof item['position'] === 'number' ? { position: item['position'] } : {}),
        ...(text(item['sessionTitle']) === '' ? {} : { sessionTitle: text(item['sessionTitle']) }),
        ...(text(item['memberId']) === '' ? {} : { memberId: text(item['memberId']) }),
        ...(text(item['role']) === '' ? {} : { role: text(item['role']) }),
        ...(typeof item['at'] === 'number' ? { at: item['at'] } : {}),
        ...(item['archived'] === true ? { archived: true } : {}),
      };
    })
    .filter((item) => item.sessionId !== '' && item.messageId !== '');
}

function nonNull<T>(value: T | null): value is T {
  return value !== null;
}

/** 最新一页跟手上的有一条重合才算接上；手上什么都没有算接不上。 */
function connects(held: readonly TimelineItem[], incoming: readonly TimelineItem[]): boolean {
  if (incoming.length === 0) return true;
  const ids = new Set(held.map((item) => item.id));
  return incoming.some((item) => ids.has(item.id));
}

function applyPage(current: TimelineState, page: Dict, asCursor: boolean): TimelineState {
  const incoming = items(page['messages']);
  // 最新一页（不带游标）接得上就只并内容，往前翻到哪、翻没翻到头以手上的为准；
  // 接不上说明中间漏了一截，改用这页的游标，往前翻才补得回来
  if (!asCursor && current.loaded && connects(current.items, incoming)) {
    return { ...current, items: mergeItems(current.items, incoming) };
  }
  const cursor = text(page['nextCursor']);
  return {
    items: mergeItems(current.items, incoming),
    loaded: true,
    hasMore: page['hasMore'] === true,
    nextCursor: cursor === '' ? null : cursor,
    loadingOlder: false,
  };
}

function memberPauses(value: unknown): Readonly<Record<string, MemberPause>> {
  const result: Record<string, MemberPause> = {};
  for (const entry of list(value)) {
    const record = asDict(entry);
    const memberId = text(record['memberId']);
    if (memberId === '') continue;
    result[memberId] = {
      memberId,
      startedAt: count(record['startedAt']),
      stoppedRounds: count(record['stoppedRounds']),
      blockedPrompts: count(record['blockedPrompts']),
    };
  }
  return result;
}

function memberNotice(value: unknown): MemberPauseNotice | null {
  const record = asDict(value);
  const textValue = text(record['text']);
  if (textValue === '') return null;
  return { id: count(record['id']), text: textValue };
}

function applyGroupsState(data: WorkspaceData, event: Dict): WorkspaceData {
  const state = asDict(event['state']);
  const sessions = list(state['sessions']).map(parseSession).filter(nonNull);
  const sessionId = text(state['sessionId']);
  let { timelines, running, queues } = data;
  if (sessions.some((session) => session.id === sessionId)) {
    running = { ...running, [sessionId]: strings(state['running']) };
    queues = { ...queues, [sessionId]: queued(state['queue']) };
    let timeline = timelines[sessionId] ?? EMPTY_TIMELINE;
    // 重开对话也会要一次最新页（不带游标）：接得上只并内容，不把翻到头的「没有更早的了」改回去
    const answered = asDict(event['page']);
    if (Object.keys(answered).length > 0) {
      timeline = applyPage(timeline, answered, text(answered['cursor']) !== '');
    }
    const latest = asDict(state['page']);
    if (Object.keys(latest).length > 0) {
      timeline = applyPage(timeline, latest, false);
    }
    timelines = { ...timelines, [sessionId]: timeline };
  }
  const members = Array.isArray(state['availableMembers'])
    ? list(state['availableMembers']).map(parseMember).filter(nonNull)
    : data.availableMembers;
  const sendError = text(state['sendError']);
  // S24：搜索结果从后端取（state.matches 或顶层 matches 都认）；没带这项就保留当前结果，别被别的事件清掉。
  const rawMatches = Array.isArray(state['matches']) ? state['matches'] : event['matches'];
  const matches = Array.isArray(rawMatches)
    ? list(rawMatches).map(parseSession).filter(nonNull)
    : data.matches;
  // G3 的 hits 带高亮位置和第几条，有就用它；老后端只有 messageMatches。
  const rawMessageMatches = Array.isArray(state['hits']) ? state['hits'] : state['messageMatches'];
  // 后台换了群（别的插件或命令行发的 switchGroup）：手上点开的对话不在新群里就放掉、新建到一半的也收起，
  // 回到新群最近那条，空群就是空的，别让页头、消息流和输入框停在上一个群的对话上。
  const activeGroupId = text(state['activeGroupId']);
  const groupChanged = activeGroupId !== data.activeGroupId;
  const keepsOpened =
    data.activeSessionId === '' ||
    sessions.some(
      (session) => session.id === data.activeSessionId && session.groupId === activeGroupId,
    );
  return {
    ...data,
    ...(groupChanged && !keepsOpened ? { activeSessionId: '', newSessionPending: false } : {}),
    matches,
    messageMatches: Array.isArray(rawMessageMatches)
      ? messageMatches(rawMessageMatches)
      : data.messageMatches,
    ready: true,
    groups: list(state['groups']).map(parseGroup).filter(nonNull),
    activeGroupId,
    sessions,
    availableMembers: members,
    timelines,
    running,
    queues,
    drafts: mergeDrafts(data.drafts, state['drafts']),
    allPaused: state['allPaused'] === undefined ? data.allPaused : state['allPaused'] === true,
    memberPauses: Array.isArray(state['memberPauses'])
      ? memberPauses(state['memberPauses'])
      : data.memberPauses,
    memberNotice:
      state['memberNotice'] === undefined ? data.memberNotice : memberNotice(state['memberNotice']),
    sendError: sendError === '' ? data.sendError : sendError,
  };
}

function applyTimeline(data: WorkspaceData, event: Dict): WorkspaceData {
  const sessionId = text(event['sessionId']);
  if (sessionId === '') {
    return data;
  }
  const current = data.timelines[sessionId] ?? EMPTY_TIMELINE;
  return {
    ...data,
    timelines: {
      ...data.timelines,
      [sessionId]: { ...current, items: mergeItems(current.items, items(event['items'])) },
    },
    running: { ...data.running, [sessionId]: strings(event['running']) },
  };
}

/** 收一条基座事件，返回新状态；不认识的事件原样返回。 */
export function applyEvent(data: WorkspaceData, event: Dict): WorkspaceData {
  switch (text(event['type'])) {
    case 'groups/state':
      return applyGroupsState(data, event);
    case 'groups/timeline':
      return applyTimeline(data, event);
    default:
      return data;
  }
}

/** 一个群里还在等批准的卡数：群列表标「N 件待批」用；审批插件没装时是 0。 */
export function pendingInGroup(
  data: WorkspaceData,
  pending: readonly ApprovalCard[],
  groupId: string,
): number {
  const sessionIds = new Set(
    data.sessions.filter((session) => session.groupId === groupId).map((session) => session.id),
  );
  return pending.filter((card) => sessionIds.has(card.conversationId)).length;
}
