export const PAGE_SIZE: number;
export const ROLE_TABLE: readonly string[];
export const ACTIVITY_STATES: readonly string[];
export const MESSAGE_SORTS: readonly string[];
export const AVATAR_KINDS: readonly string[];
export const DEFAULT_AVATAR_ICONS: Readonly<Record<string, string>>;

export interface GroupRecord {
  id: string;
  name: string;
  members: string[];
  roster?: import('./mentions.d.mts').GroupRosterMember[];
  roles: string[];
  createdAt: number;
  updatedAt?: number;
}

export interface SessionRecord {
  id: string;
  groupId: string;
  title: string;
  titleSource: string;
  archived: boolean;
  /** S24：归档时刻，未归档或老会话没有。 */
  archivedAt?: number;
  createdAt: number;
  updatedAt: number;
  sourceSessionId?: string | null;
  forkMessageId?: string | null;
}

export interface SideQuestionRecord {
  sessionId: string;
  question: string;
  messages: MessageRecord[];
  at: number;
  messageCount?: number;
}

export interface MessageRecord {
  id: string;
  sessionId: string;
  groupId: string;
  text: string;
  memberId: string;
  role: string;
  at: number;
  seq: number;
  content?: string;
  /** 成员第几轮说的；你说的话没有。 */
  round?: number;
  /** 工具调用、审批进度这类细节。 */
  detail?: Record<string, unknown>;
}

export interface MessagePage {
  /** 请求时带的游标；空串表示要的是最新一页。 */
  cursor: string;
  messages: MessageRecord[];
  nextCursor: string | null;
  hasMore: boolean;
  summary: { count: number; total: number; from: string | null; to: string | null };
}

export interface MemberPauseRecord {
  memberId: string;
  startedAt: number;
  stoppedRounds: number;
  blockedPrompts: number;
}

export interface MemberPauseNotice {
  id: number;
  text: string;
}

export interface GroupState {
  groups: GroupRecord[];
  activeGroupId: string;
  sessions: SessionRecord[];
  messages: MessageRecord[];
  inbox: Record<string, unknown>[];
  usage: Record<string, unknown>[];
  context: Record<string, unknown>[];
  previews: { instanceId: string; sources: Record<string, unknown>[]; opens: number };
  avatars: import('./avatar.d.mts').AvatarState;
  sideQuestions: Map<string, SideQuestionRecord>;
  memberPauses: Map<string, MemberPauseRecord>;
  availableMembers: { id: string; label: string }[];
  allPaused: boolean;
  memberNotice: MemberPauseNotice | null;
  noticeSeq: number;
  createdAt: number;
  /** 排队等发的话（queue.mjs 用到才建）：群会话号 → 排着的话。 */
  queues?: Map<string, import('./queue.d.mts').QueuedSend[]>;
  /** 输入框里没发的草稿（drafts.mjs 用到才建）：草稿的键 → 正文和附件。 */
  drafts?: Map<string, import('./drafts.d.mts').ComposerDraft>;
}

export function createGroupState(now?: number): GroupState;
export function isMemberPaused(state: GroupState, memberId: string): boolean;
export function beginMemberPause(
  state: GroupState,
  memberId: string,
  now?: number,
): (MemberPauseRecord & { alreadyPaused: boolean }) | null;
export function recordMemberPauseStop(state: GroupState, memberId: string): void;
export function recordMemberPauseBlocked(state: GroupState, memberId: string): void;
export function endMemberPause(
  state: GroupState,
  memberId: string,
  now?: number,
): {
  durationMs: number;
  stoppedRounds: number;
  blockedPrompts: number;
  message: string;
} | null;
export function createGroup(state: GroupState, input?: unknown): GroupRecord;
export function switchGroup(state: GroupState, groupId: string): GroupRecord | null;
export function activeGroup(state: GroupState): GroupRecord | null;
export function setGroupRoles(
  state: GroupState,
  groupId: string,
  roles: unknown,
): GroupRecord | null;
export function createSession(state: GroupState, input?: unknown): SessionRecord;
export function renameSession(
  state: GroupState,
  sessionId: string,
  title: string,
): SessionRecord | null;
export function ensureSessionTitles(state: GroupState): boolean;
export function searchSessions(state: GroupState, keyword: string): SessionRecord[];
export function archiveSession(state: GroupState, sessionId: string): SessionRecord | null;
export function restoreSession(state: GroupState, sessionId: string): SessionRecord | null;
export function appendMessage(state: GroupState, input?: unknown): MessageRecord;
export function listMessages(state: GroupState, options?: unknown): MessageRecord[];
export function forkSession(
  state: GroupState,
  input: { id?: string; sessionId: string; fromMessageId?: string; title?: string } | unknown,
): SessionRecord | null;
export function forkSessionFromSummary(
  state: GroupState,
  input: { id?: string; sessionId: string; summary: string; title?: string } | unknown,
): SessionRecord | null;
/** 成员的显示名：注册表报的名字优先，其次群名单，最后退回编号。 */
export function memberLabelOf(state: GroupState, memberId: string): string;
export function listSessionsByMember(state: GroupState, memberId: string): SessionRecord[];
export function searchHistory(
  state: GroupState,
  keyword: string,
): { sessionId: string; messageId: string; snippet: string }[];
export function sideQuestion(
  state: GroupState,
  input: { sessionId: string; question: string } | unknown,
): SideQuestionRecord;
export function closeSideQuestion(state: GroupState, sessionId?: string): number;
export function pageMessages(state: GroupState, options?: unknown): MessagePage;
export function upsertInbox(state: GroupState, input?: unknown): Record<string, unknown>;
export function markInboxRead(state: GroupState, ids?: unknown): number;
export function viewInbox(state: GroupState): Record<string, unknown>[];
export function recordUsage(state: GroupState, input?: unknown): Record<string, unknown>;
export function recordCompaction(state: GroupState, input?: unknown): Record<string, unknown>;
export function usageView(state: GroupState): Record<string, unknown>;
export function openPreview(state: GroupState, input?: unknown): Record<string, unknown>;
export function previewView(state: GroupState): Record<string, unknown>;
export function uploadAvatar(
  state: GroupState,
  input?: unknown,
): { ok: true; avatar: import('./avatar.d.mts').AvatarRecord } | { ok: false; error: string };
export function avatarView(
  state: GroupState,
  kind: unknown,
  id: unknown,
): import('./avatar.d.mts').AvatarView;
export function viewState(state: GroupState, sessionId?: string): Record<string, unknown>;
