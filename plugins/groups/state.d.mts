export const PAGE_SIZE: number;
export const ROLE_TABLE: readonly string[];
/** 第一次打开自动建的那个群叫什么。 */
export const DEFAULT_GROUP_NAME: string;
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
  /** 被移出这个群的成员编号：点名点到他也不会被自动拉回群，发给这个群的话不再发给他。 */
  removedMembers?: string[];
}

export interface SessionRecord {
  id: string;
  groupId: string;
  title: string;
  titleSource: string;
  archived: boolean;
  /** S24：归档时刻，未归档或老会话没有。 */
  archivedAt?: number;
  /** 进「最近删除」的时刻；没删没有。 */
  deletedAt?: number;
  createdAt: number;
  updatedAt: number;
  sourceSessionId?: string | null;
  forkMessageId?: string | null;
  /** 派活按任务标题起名、标题超长被截断时，任务全名记在这里供悬停看；没截断或改过名就没有。 */
  fullTitle?: string;
  /** 侧边会话标 'side'（只带原会话摘要和摘要之后的对话）；普通分叉和加这个字段之前的老会话没有。 */
  kind?: string;
  /** 帮手小组：最后一次收起时间；没收起过没有。 */
  rewoundAt?: number;
  /** 帮手小组：最后一次收起新标了多少条。 */
  rewoundCount?: number;
  /** 帮手小组：收起后需要补上下文的成员编号列表。 */
  rewindPending?: string[];
  /** G2：会话自己定的权限档；没有就跟设置里的默认档。 */
  permissionTier?: 'read-only' | 'workspace-write' | 'full';
  /** G2：会话绑的本机文件夹，第一个是成员的工作目录。 */
  workspaces?: string[];
  /** G3：会话从哪来：主会话、派出会话、侧边会话。 */
  origin?: 'main' | 'dispatched' | 'side';
  /** G3：这个会话里的成员（新建时选的、点名拉进来的、老数据小组名单）。 */
  members?: string[];
  /** G3：没点名时先发给谁；老会话没有，照旧跟分工规则。 */
  primaryMemberId?: string;
  /** G3：派出会话的派出方成员。 */
  dispatchedBy?: string;
  /** G3：派出会话所属的主会话。 */
  mainSessionId?: string;
  /** G3：升级前它在哪个小组。 */
  legacyGroupName?: string;
  /** G3：模型起标题试过没有（只试一次）。 */
  modelTitleTried?: boolean;
  /** G8：会话模式；没有就是普通。 */
  mode?: 'normal' | 'plan' | 'goal';
  /** G8：目标模式的目标和进度。 */
  goal?: {
    objective: string;
    maxRounds: number;
    rounds: number;
    status: 'running' | 'achieved' | 'exhausted' | 'blocked' | 'stopped';
    startedAt: number;
    endedAt?: number;
  };
  /** G8：计划模式这一轮回完要交计划卡。 */
  planPending?: boolean;
  /** G8：交给审批、还没定的计划卡。 */
  planCard?: { id: string; memberId: string; approvalSessionId: string; at: number };
  /** G8：目标说明发过没有（只在目标第一句前带）。 */
  goalAnnounced?: boolean;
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
  /** 帮手小组：回到这句之前，从这里起的消息标成已收起；内容还在，界面折叠着能展开。 */
  rewound?: boolean;
  /** 工具调用、审批进度这类细节。 */
  detail?: Record<string, unknown>;
  /** 帮手小组：这句 user 消息实际发给过的成员；加这个字段之前发的旧消息没有。 */
  to?: string[];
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

export interface SessionEnvRecord {
  sessionId: string;
  cwd: string;
  model: string;
  permissionMode: string;
  at: number;
}

export interface GroupState {
  groups: GroupRecord[];
  activeGroupId: string;
  /** 最近一次换群后跟着换上的当前对话；空串是那个群还没有对话。 */
  currentSessionId?: string;
  sessions: SessionRecord[];
  messages: MessageRecord[];
  inbox: Record<string, unknown>[];
  usage: Record<string, unknown>[];
  /** 会话环境：成员编号 → 最新一份环境，状态栏的数据源。 */
  env: Record<string, SessionEnvRecord>;
  /** 会话环境按成员编号 → 会话号各存一份，右栏「对话概览」按当前会话取。 */
  envBySession?: Record<string, Record<string, SessionEnvRecord>>;
  context: Record<string, unknown>[];
  previews: { instanceId: string; sources: Record<string, unknown>[]; opens: number };
  avatars: import('./avatar.d.mts').AvatarState;
  sideQuestions: Map<string, SideQuestionRecord>;
  memberPauses: Map<string, MemberPauseRecord>;
  availableMembers: { id: string; label: string }[];
  /** 自动建过「主对话」没有：落盘记一次，删光了也不再建。 */
  defaultGroupCreated?: boolean;
  allPaused: boolean;
  memberNotice: MemberPauseNotice | null;
  noticeSeq: number;
  createdAt: number;
  /** 排队等发的话（queue.mjs 用到才建）：群会话号 → 排着的话。 */
  queues?: Map<string, import('./queue.d.mts').QueuedSend[]>;
  /** 输入框里没发的草稿（drafts.mjs 用到才建）：草稿的键 → 正文和附件。 */
  drafts?: Map<string, import('./drafts.d.mts').ComposerDraft>;
  /** 在回话的成员（timeline.mjs 用到才建）：会话号 → 成员 → 还压着几句。 */
  running?: Map<string, Map<string, number>>;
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
/** 名单里哪个是管家；没有就取第一位，空名单给 null。 */
export function butlerMemberOf(
  members: unknown,
): { id: string; label?: string; role?: string } | null;
/** 库里建过群没有：现在有群，或者以前自动建过。 */
export function hasGroupHistory(state: GroupState): boolean;
/** 空库第一次收到名单时建「主对话」，只放管家并建一个空会话；已经有群或建过就给 null。 */
export function createDefaultGroup(
  state: GroupState,
  members: unknown,
): { group: GroupRecord; session: SessionRecord } | null;
/** 换当前群，并把 state.currentSessionId 换成那个群最近的对话（空群为空串）。 */
export function switchGroup(state: GroupState, groupId: string): GroupRecord | null;
/** 群里最近更新、没归档也没进「最近删除」的对话编号；没有回空串。 */
export function latestSessionIn(state: GroupState, groupId: string): string;
export function activeGroup(state: GroupState): GroupRecord | null;
export function setGroupRoles(
  state: GroupState,
  groupId: string,
  roles: unknown,
): GroupRecord | null;
/** 管家群的群编号（和 packages/contracts 的 BUTLER_GROUP_ID 同值），这个群不许删。 */
export const BUTLER_GROUP_ID: string;
/** 群名最长多少字。 */
export const GROUP_NAME_LIMIT: number;
/** 消息正文最长多少字，超了截断并注明原长。 */
export const MESSAGE_TEXT_LIMIT: number;
/** 群里还在回话的会话编号。 */
export function runningSessionsInGroup(state: GroupState, groupId: string): string[];
/** 删群：只摘掉群本身，把群里的会话编号交回给调用方走删会话路径；管家群、有会话在跑时回错误码。 */
export function deleteGroup(
  state: GroupState,
  groupId: string,
): { ok: true; group: GroupRecord; sessionIds: string[] } | { ok: false; error: string };
/** 改群名：两头空白去掉、最多 GROUP_NAME_LIMIT 字；空名字回错误码、名字不动。 */
export function updateGroup(
  state: GroupState,
  groupId: string,
  name: unknown,
): { ok: true; group: GroupRecord } | { ok: false; error: string };
/** 移出成员：群名单和编号表一起去掉并记进 removedMembers；这位成员在群里还有会话在跑时回错误码。 */
export function removeMember(
  state: GroupState,
  groupId: string,
  memberId: unknown,
): { ok: true; group: GroupRecord } | { ok: false; error: string };
export function createSession(state: GroupState, input?: unknown): SessionRecord;
/** 派活对话名最多几个字。 */
export const DISPATCH_TITLE_MAX: number;
/** 派活对话名：任务标题首行截到 DISPATCH_TITLE_MAX 个字，超了补「…」。 */
export function dispatchSessionTitle(taskTitle: unknown): string;
/** 派活新开对话按任务标题起名；会话已在就原样返回，不改名；标题或编号为空回 null。 */
export function openDispatchSession(state: GroupState, input?: unknown): SessionRecord | null;
/** 派活发给成员的原话记进这段对话当用户的一句；会话不在、话为空或紧挨着重发同一句回 null。 */
export function appendDispatchPrompt(state: GroupState, input?: unknown): MessageRecord | null;
export function renameSession(
  state: GroupState,
  sessionId: string,
  title: string,
): SessionRecord | null;
export function ensureSessionTitles(state: GroupState): boolean;
export function searchSessions(state: GroupState, keyword: string): SessionRecord[];
export function archiveSession(state: GroupState, sessionId: string): SessionRecord | null;
export function restoreSession(state: GroupState, sessionId: string): SessionRecord | null;
/** 「最近删除」保留多久（毫秒）。 */
export const TRASH_KEEP_MS: number;
/** 删会话先进「最近删除」；成员还在回话时返回 null。 */
export function trashSession(
  state: GroupState,
  sessionId: string,
  now?: number,
): SessionRecord | null;
/** 从「最近删除」拿回来。 */
export function untrashSession(state: GroupState, sessionId: string): SessionRecord | null;
/** 放满保留期、到点该彻底删的会话编号。 */
export function expiredTrash(state: GroupState, now?: number, keepMs?: number): string[];
/** 彻底删掉一个会话和它的消息、收件箱、草稿、排队；成员还在回话时返回 null 不删。 */
export function deleteSession(state: GroupState, sessionId: string): SessionRecord | null;
export function appendMessage(state: GroupState, input?: unknown): MessageRecord;
export function listMessages(state: GroupState, options?: unknown): MessageRecord[];
export function forkSession(
  state: GroupState,
  input:
    | {
        id?: string;
        sessionId: string;
        fromMessageId?: string;
        title?: string;
        /** 'side' 是侧边会话：只带原会话最近一条压缩摘要和摘要之后到分叉点的对话，记 kind: 'side'。 */
        mode?: 'side';
        /** 侧边会话自带一份摘要当最近一条摘要。 */
        summary?: string;
      }
    | unknown,
): SessionRecord | null;
export function forkSessionFromSummary(
  state: GroupState,
  input:
    | {
        id?: string;
        sessionId: string;
        summary: string;
        title?: string;
        /** 'side' 是侧边会话：给的摘要当最近一条摘要，后面接原会话摘要之后的全部对话。 */
        mode?: 'side';
      }
    | unknown,
): SessionRecord | null;
export function rewindSession(
  state: GroupState,
  input: { sessionId: string; messageId: string } | unknown,
):
  | { ok: true; rewoundCount: number; rewindPending: string[]; items: MessageRecord[] }
  | { ok: false; error: string };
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
export function recordSessionEnv(state: GroupState, input?: unknown): SessionEnvRecord | null;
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
