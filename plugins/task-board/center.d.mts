export type TaskStatus =
  'open' | 'claimed' | 'submitted' | 'accepted' | 'stuck' | 'replan' | 'lost' | 'cancelled';

export type ActorRole = 'scheduler' | 'executor' | 'dispatcher' | 'user' | 'system';

export interface Actor {
  readonly role: ActorRole;
  readonly memberId?: string;
  readonly sessionId?: string;
}

export interface TaskClaim {
  memberId: string;
  sessionId: string;
  /** 这一代的号：每领一次加一，旧会话带旧号来交回、放回、报失败一律被拒。 */
  claimEpoch?: number;
  version: number;
  /** 领取时任务内容（标题、目标、步骤、怎么验、写范围、只读、仓库）的指纹：交回时版本变了但指纹一样，照当前版本收。 */
  fingerprint?: string;
  claimedAt: number;
  leaseUntil: number;
  /** 主会话自己领的活：交回、续租不受会话归属限制。 */
  bySelf?: boolean;
  model?: string;
  worktreePath?: string;
  /** 会话最后一次报平安；有它才用心跳判存活，没有的照旧按续租判。 */
  heartbeatAt?: number;
  hung?: boolean;
  hungNotified?: boolean;
  noProgressKey?: string;
  doing?: string;
  doingSince?: number;
  doingTimeoutMs?: number;
  pid?: number | string;
  /** 看门狗预警：只提醒上级，不改状态、不清领取记录、不放开写范围。 */
  watchAlert?: WatchAlert | null;
  /** 上级下发、成员心跳领取的指令：消费后带 ackCommandSeq 回报清掉。 */
  watchCommand?: WatchCommand | null;
}

/** 看门狗或成员上报的结构化预警。 */
export interface WatchAlert {
  kind: string;
  reason: string;
  detail: string;
  since: number;
  notifiedAt: number;
  repeatCount: number;
  /** 这个时刻之前不重复提醒；watchDecision(continue) 会顺延。 */
  snoozeUntil: number;
}

/** 上级下发、成员消费的处置指令。 */
export interface WatchCommand {
  seq: number;
  action: 'stop_command' | 'stop_session';
  guidance: string;
  issuedAt: number;
  requeue?: boolean;
}

export interface TaskFailure {
  at: number;
  memberId: string;
  model: string;
  kind: string;
  message: string;
  final: boolean;
}

export interface DeliveryArtifact {
  readonly path: string;
  readonly absolutePath: string;
  readonly type: string;
  readonly description: string;
}

export interface CenterTask {
  id: string;
  parentId: string;
  title: string;
  goal: string;
  repoPath: string;
  writeScope: string[];
  readOnly: boolean;
  steps: string[];
  verify: string;
  stopWhen: string;
  notes: string;
  dependsOn: string[];
  order: number;
  pinnedMember: string;
  sessionPolicy: 'auto' | 'new' | 'continue';
  taskType: string;
  /** 分组还要往下拆下一轮：下级全通过也不自动收，最后一轮做完由调度改成 false。 */
  moreRounds?: boolean;
  /**
   * 会拉起整套界面跑测试或出包的重活标记：true 一次只跑一件，false 明确不是，
   * 没写（null 或没有这个字段）由派活照任务卡文字认。
   */
  heavy?: boolean | null;
  container?: boolean;
  /** 界面发得粗、等主助手补全步骤和写范围的：待领但不自动派。 */
  needsSplit?: boolean;
  /** 右栏「停下」放回的件停在队里等人点「派出」：派活程序不领它。 */
  held?: boolean;
  /** 有人点名派过（主会话 dispatch_task / task_reassign、发布时 dispatchNow，或用户点「派出」）：派活程序有空位才领它。 */
  dispatchRequested?: boolean;
  /** 中断了：风或电脑中途关掉、会话没了放回队里时记下，等人选接着做还是丢掉；没中断是 null。 */
  interrupted?: {
    at: number;
    memberId: string;
    sessionId: string;
    progress: string;
    worktreePath: string;
    reason: string;
  } | null;
  /** 选了接着做：派活起会话时复用原工作副本，不删掉重建。 */
  resumeWorkspace?: boolean;
  status: TaskStatus;
  version: number;
  versionNote: string;
  attempt: number;
  failures: TaskFailure[];
  /** 这件已经领到第几代；旧存档没有这个字段按 0 读。 */
  claimEpoch?: number;
  claim: TaskClaim | null;
  /** 标失联时留下的原领取信息：claim 清掉后验收还能认出是谁做的、是不是自做件。 */
  lastClaim?: Pick<TaskClaim, 'memberId' | 'sessionId' | 'bySelf'> | null;
  progress?: { text: string; at: number; by: string } | null;
  workspace?: { path: string; baseCommit: string; targetBranch?: string } | null;
  merge?: {
    status: 'pending' | 'merged' | 'blocked' | 'abandoned';
    error: string;
    at: number;
    /** 并回失败过几次；自动再并的间隔按它算。 */
    attempts?: number;
    /** 下次自动再并的时刻；没有就是不等，或者已经不再自动并。 */
    nextRetryAt?: number;
    /** 并回去是人手工做的：派活没并成，叫人并完标一下。 */
    manual?: boolean;
  } | null;
  lastMemberId: string;
  lastSessionId: string;
  /** 交代这件活的那段群对话编号；不是在对话里登记的是空串（老存档读出来也补成空串）。 */
  sourceConversationId?: string;
  /** 主会话自己做完、没经成员领和交就验收的：报表单独统计，不拉低成员平均耗时。 */
  doneBySelf?: boolean;
  submission: {
    at: number;
    version: number;
    summary: string;
    changedFiles: string[];
    /** 交回时的提交号；没写的空串（验收靠它看改了哪些提交）。 */
    commit: string;
    /** 交回时所在的分支；没写的空串。 */
    branch: string;
    /** 程序从工作目录收集到的新文件；路径已核对在写范围内。 */
    artifacts?: DeliveryArtifact[];
    /** 相对路径 → 提交时的差异文本，超过上限会明确截断。 */
    diffs?: Record<string, string>;
    memberId: string;
    /** 方案并行稿整合前几家的原稿；不是并行稿的没有这一项。 */
    drafts?: { memberId: string; ok: boolean; text: string }[];
    /** 异步核提交号的结果：verified 表示核过，files 是提交改动文件及状态。 */
    check?: {
      reason: string;
      verified: boolean;
      files: { status: string; path: string }[];
    };
  } | null;
  review: { at: number; verdict: 'accepted' | 'rejected'; note: string; output: string } | null;
  /** 待验收超时催验的发出时刻；有它就不重复催，改需求重交时清空。 */
  reviewNudgedAt?: number | null;
  /** 交回后待异步核提交号：hashes 是要核的提交号，服务层核完调 commitChecked 清掉。 */
  commitCheck?: { pending: boolean; hashes: string[] } | null;
  stuckReason: string;
  cancelReason: string;
  createdAt: number;
  updatedAt: number;
  startedAt: number | null;
  finishedAt: number | null;
  segmentStartedAt: number | null;
  activeMs: number;
  usage: {
    input: number;
    contextSize: number;
    cost: number;
    currency: string;
    tokenReported: boolean;
    costReported: boolean;
    estimated: boolean;
  };
}

export interface CenterEvent {
  taskId: string;
  actor: string;
  kind: string;
  text: string;
  at: number;
}

/** 指挥岗在岗记录：谁、从何时起、最后一次动静。 */
export interface CommanderRecord {
  who: string;
  since: number;
  lastBeatAt: number;
}

export interface Center {
  seq: number;
  reservedIds: Set<string>;
  tasks: Map<string, CenterTask>;
  schedulerSeenAt: number;
  commander: CommanderRecord | null;
}

export interface CenterSnapshot {
  seq?: number;
  reservedIds?: string[];
  tasks?: CenterTask[];
  schedulerSeenAt?: number;
  commander?: CommanderRecord | null;
}

export interface ActionResult {
  ok: boolean;
  error: string;
  task?: CenterTask;
  events: CenterEvent[];
  changed: string[];
  returned?: boolean;
  empty?: boolean;
}

/** 排队为什么还没开始；「等主会话或你派」没有种类，只在 blocked 那句里。 */
export type BlockedKind =
  | ''
  | 'proposal'
  | 'interrupted'
  | 'container'
  | 'pinned'
  | 'voidedDependency'
  | 'dependency'
  | 'scope';

/** 卡住它的那件：依赖没做完的、作废的依赖、占着文件的那件。 */
export interface BlockedRef {
  id: string;
  title: string;
}

export interface BlockedDetail {
  kind: BlockedKind;
  refs: BlockedRef[];
}

export interface CenterTaskView extends CenterTask {
  statusLabel: string;
  children: string[];
  blocked: string;
  /** 排队为什么还没开始（右栏按它配短句）；不排队的是空串。 */
  blockedKind: BlockedKind;
  /** 卡住它的那几件；没有是空数组。 */
  blockedRefs: BlockedRef[];
  leaseLeftMs: number | null;
}

export interface CenterView {
  tasks: CenterTaskView[];
  schedulerAway: boolean;
  counts: Record<TaskStatus, number>;
  /** 在岗记录；idle 是视图里算好的「超过 5 分钟没动静」。 */
  commander: (CommanderRecord & { idle: boolean }) | null;
}

export const STATUS: Readonly<Record<TaskStatus, TaskStatus>>;
export const STATUS_LABELS: Readonly<Record<TaskStatus, string>>;
/** 排队的件还没人点名派时的排队原因。 */
export const AWAIT_DISPATCH: string;
/** 中断了的件排队原因开头那几个字。 */
export const INTERRUPTED_PREFIX: string;
export const LEASE_MS: number;
export const SELF_LEASE_MS: number;
export const HUNG_AFTER_MS: number;
export const HUNG_RELEASE_MS: number;
export const MAX_CLAIM_MS: number;
export const DEFAULT_DOING_TIMEOUT_MS: number;
export const EXIT_TAIL_LIMIT: number;
export const MAX_REJECTS: number;
export const MAX_SESSION_FAILURES: number;
export const SCHEDULER_AWAY_MS: number;
export const COMMANDER_IDLE_MS: number;
export const TITLE_MAX: number;
export const REVIEW_NUDGE_MS: number;
export const WATCH_ALERT_REPEAT_MS: number;
export const DEFAULT_WATCH_EXTEND_MS: number;

export function normalizeScopePath(path: string): string;
export function scopesOverlap(
  a: { repoPath?: string; writeScope?: string[] },
  b: { repoPath?: string; writeScope?: string[] },
): boolean;
export function outOfScope(task: { writeScope?: string[] }, changedFiles: string[]): string[];
export function createCenter(snapshot?: CenterSnapshot): Center;
export function snapshotOf(center: Center): Required<Omit<CenterSnapshot, 'reservedIds'>>;
export function blockedDetail(center: Center, task: CenterTask, memberId?: string): BlockedDetail;
export function blockedReason(center: Center, task: CenterTask, memberId?: string): string;
export function publish(center: Center, actor: Actor, input: unknown, now: number): ActionResult;
export function propose(center: Center, actor: Actor, input: unknown, now: number): ActionResult;
export function edit(center: Center, actor: Actor, input: unknown, now: number): ActionResult;
export function cancel(center: Center, actor: Actor, input: unknown, now: number): ActionResult;
export function claim(center: Center, actor: Actor, input: unknown, now: number): ActionResult;
export function renew(center: Center, actor: Actor, input: unknown, now: number): ActionResult;
export function heartbeat(
  center: Center,
  actor: Actor,
  input: unknown,
  now: number,
): ActionResult & { watchCommand?: WatchCommand | null };
export function watchAlert(center: Center, actor: Actor, input: unknown, now: number): ActionResult;
export function watchDecision(
  center: Center,
  actor: Actor,
  input: unknown,
  now: number,
): ActionResult;
export function attachWorktree(
  center: Center,
  actor: Actor,
  input: unknown,
  now: number,
): ActionResult;
export function submit(center: Center, actor: Actor, input: unknown, now: number): ActionResult;
export function commitChecked(
  center: Center,
  actor: Actor,
  input: unknown,
  now: number,
): ActionResult;
export function stuck(center: Center, actor: Actor, input: unknown, now: number): ActionResult;
export function accept(center: Center, actor: Actor, input: unknown, now: number): ActionResult;
export function startBySelf(
  center: Center,
  actor: Actor,
  input: unknown,
  now: number,
): ActionResult;
export function reject(center: Center, actor: Actor, input: unknown, now: number): ActionResult;
export function reassign(center: Center, actor: Actor, input: unknown, now: number): ActionResult;
export function reopen(center: Center, actor: Actor, input: unknown, now: number): ActionResult;
export function sessionFailed(
  center: Center,
  actor: Actor,
  input: unknown,
  now: number,
): ActionResult;
export function processExited(
  center: Center,
  actor: Actor,
  input: unknown,
  now: number,
): ActionResult;
export function sweep(center: Center, now: number): ActionResult;
export function current(center: Center, actor: Actor, input: unknown): ActionResult;
export function requeue(center: Center, actor: Actor, input: unknown, now: number): ActionResult;
export function release(center: Center, actor: Actor, input: unknown, now: number): ActionResult;
export function recordUsage(
  center: Center,
  actor: Actor,
  input: unknown,
  now: number,
): ActionResult;
export function mergeDone(center: Center, actor: Actor, input: unknown, now: number): ActionResult;
export function followUpOf(center: Center, taskId: string, memberId: string): CenterTask | null;
export function viewCenter(center: Center, now: number): CenterView;
export function taskCard(task: CenterTask): string;
export function commanderTake(
  center: Center,
  actor: Actor,
  input: unknown,
  now: number,
): ActionResult & { commander?: CommanderRecord | null };
export function commanderRelease(
  center: Center,
  actor: Actor,
  input: unknown,
  now: number,
): ActionResult & { note?: string };
export function commanderBeat(
  center: Center,
  actor: Actor,
  input: unknown,
  now: number,
): ActionResult & { beat?: boolean; commander?: CommanderRecord | null };
