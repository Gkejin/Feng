/** M9 派活、任务清单与决策门的后端契约：手写类型守卫，沿用本包既有写法。 */

import type { ScheduleRecord, ScheduleRunRecord } from './schedules.js';

export const DISPATCH_COMMAND_EVENT = 'dispatch/command';
export const DISPATCH_STATE_EVENT = 'dispatch/state';
/** 派活插件对其它插件提供的服务名（如主会话用的任务中心 MCP 配置）。 */
export const DISPATCH_SERVICE = 'dispatch:service';
export const DISPATCH_NOTICE_EVENT = 'dispatch/notice';
export const TASK_BOARD_COMMAND_EVENT = 'task-board/command';
export const TASK_BOARD_STATE_EVENT = 'task-board/state';
export const TASK_BOARD_LOG_EVENT = 'task-board/log';

export type DecisionConfidence = 'certain' | 'likely' | 'unsure';
export type DecisionGateStatus = 'open' | 'resolved';
export type TaskStatus = 'queued' | 'blocked' | 'running' | 'done' | 'cancelled';

export interface DecisionOptionView {
  readonly id: string;
  readonly label: string;
  /** 这一项要改哪些文件；空数组表示确认不改文件，但字段必须给出。 */
  readonly files: readonly string[];
  readonly estimateMinutes: number;
  readonly reversible: boolean;
  readonly confidence: DecisionConfidence;
  readonly recommended: boolean;
}

export interface DecisionGateView {
  readonly id: string;
  readonly taskId: string;
  readonly question: string;
  readonly status: DecisionGateStatus;
  readonly options: readonly DecisionOptionView[];
  readonly selectedOptionId: string | null;
  readonly createdAt: number;
  readonly submittable: boolean;
}

export interface TaskView {
  readonly id: string;
  readonly title: string;
  readonly groupId: string;
  readonly memberIds: readonly string[];
  readonly status: TaskStatus;
  readonly sessionIds: readonly string[];
  readonly text: string;
  readonly decisionId: string | null;
  readonly createdAt: number;
}

export interface UsageByGroupView {
  readonly groupId: string;
  readonly day: string;
  readonly memberId: string;
  readonly used: number;
  readonly size: number;
  readonly cost: number;
  readonly tokenReported?: boolean;
  readonly costReported?: boolean;
  readonly currency?: string;
  readonly estimated?: boolean;
}

export interface TaskBoardLogView {
  readonly id: string;
  readonly taskId: string;
  readonly sessionId: string;
  readonly kind: 'static_loaded' | 'dynamic_loaded' | 'handoff' | 'decision' | 'usage';
  readonly text: string;
  readonly at: number;
}

/**
 * 指挥岗在岗记录：谁当指挥、从何时起、最后一次动静；超过 5 分钟没动静别人可接班。
 * who 记的是本机身份（MCP 的 owner）：调度工具顺带刷新动静按同一个身份认，
 * 接岗时填别的名字会让两边对不上、被当成没动静顶掉，所以接岗一律按本机身份记。
 */
export interface CommanderView {
  readonly who: string;
  readonly since: number;
  readonly lastBeatAt: number;
  /** 视图里算好的：是不是已经超过 5 分钟没动静。 */
  readonly idle?: boolean;
}

export interface TaskBoardStateView {
  readonly tasks: readonly TaskView[];
  readonly decisions: readonly DecisionGateView[];
  readonly contextLoads: readonly TaskBoardLogView[];
  readonly logs: readonly TaskBoardLogView[];
  readonly usageByGroup: readonly UsageByGroupView[];
  readonly lastRecap: string | null;
  /** 现在谁在当指挥；空岗是 null。老版本状态不带这一项。 */
  readonly commander?: CommanderView | null;
}

export interface DispatchOperationView {
  readonly id: string;
  readonly kind: 'read' | 'write';
  readonly command: string;
  readonly allowed: boolean;
  readonly approvalId: string;
  readonly at: number;
}

/** 定时任务插件认的派活命令；新加一条要同时登记到插件清单和外壳放行表。 */
export const SCHEDULE_COMMAND_OPS = [
  'schedule-list',
  'schedule-add',
  'schedule-remove',
  'schedule-pause',
  'schedule-resume',
  'schedule-set-catchup',
  'schedule-run-now',
  'schedule-update',
] as const;

export type ScheduleCommandOp = (typeof SCHEDULE_COMMAND_OPS)[number];

/** 定时派活一条：存档字段加上算好的下一次运行时刻（ISO 8601，暂停时为 null）。 */
export interface ScheduleView extends ScheduleRecord {
  readonly nextRun: string | null;
  /**
   * 历次运行记录，最新的在前，最多 SCHEDULE_RUN_HISTORY_LIMIT 条；
   * 老版本插件不带这一项，界面按空列表处理。
   */
  readonly runs?: readonly ScheduleRunRecord[];
}

/**
 * 风改自己（有源码的那条路）：改 Feng 源码的活验收通过、改动并回去以后，派活排队出一次新版。
 * running 正在跑整轮检查和打包；done 新版放进了源码的「发布」文件夹；failed 没出成，failedStep 说卡在哪一步。
 */
export interface SelfReleaseView {
  readonly status: 'running' | 'done' | 'failed';
  readonly startedAt: number;
  readonly finishedAt: number | null;
  /** 出好的版本号；没出好是空串。 */
  readonly version: string;
  /** 没出成卡在哪一步，用日常话写；出好了或还在出是空串。 */
  readonly failedStep: string;
  /** 这次跑的全部输出存在哪个文件。 */
  readonly logFile: string;
  /** 出的时候又并进来新改动：这次出完再出一次。 */
  readonly queued: boolean;
  /** 因为哪几件任务出的。 */
  readonly taskIds: readonly string[];
}

/** 一档额度在界面上的样子：剩余比例拿不到是 null，到重置时刻前记成耗尽。 */
interface QuotaWindowRowView {
  readonly resetAt: number;
  readonly source: 'auto_error' | 'auto_status' | 'manual';
  readonly observedAt: number;
  readonly remainingPercent: number | null;
  readonly exhausted: boolean;
}

/** 一个成员的一个账号：同一成员当前在用的账号排第一。 */
interface QuotaAccountRowView {
  readonly memberId: string;
  readonly account: string;
  readonly display: string | null;
  readonly current: boolean;
  readonly suspectSwitched: boolean;
  readonly five_hour?: QuotaWindowRowView;
  readonly weekly?: QuotaWindowRowView;
}

export interface DispatchStateView {
  readonly paused: boolean;
  readonly readOnly: boolean;
  readonly readOnlyPending: boolean;
  readonly readOnlyStoppedMembers: readonly string[];
  readonly pauseStartedAt: number | null;
  readonly runningSessions: readonly {
    readonly sessionId: string;
    readonly memberId: string;
    readonly status?: 'running' | 'closed';
  }[];
  readonly queuedTasks: readonly string[];
  readonly operations: readonly DispatchOperationView[];
  readonly toneCheck: {
    readonly scriptPath: string;
    readonly lastProblem: string;
  };
  readonly mcpServerName: string;
  readonly mcpServers?: readonly {
    readonly name: string;
    readonly command: string;
    readonly args: readonly string[];
    readonly envKeys: readonly string[];
  }[];
  readonly decisionRejections: readonly string[];
  readonly deferredTaskIds?: readonly string[];
  /**
   * 定时派活的全部条目。条目现在由定时任务插件管，外壳把它的状态并进派活状态再发给界面，
   * 所以这一项照旧从派活状态里读；定时任务插件关掉时是空数组。
   */
  readonly schedules?: readonly ScheduleView[];
  /** 收到的成员名额的指纹（dispatch-quota.ts）；还没收到是 null，外壳对不上就再交一次。 */
  readonly quotaStamp?: string | null;
  /** 按账号摊平的额度行：同一成员当前在用的账号排第一；老版本插件不带这一项。 */
  readonly quotaRows?: readonly QuotaAccountRowView[];
  /** 最近一次出新版；没出过是 null，老版本插件不带这一项。 */
  readonly selfRelease?: SelfReleaseView | null;
  /** 派活停摆：连着三轮有件没派出时是几点起、卡在哪；派得动了是 null，老版本插件不带这一项。 */
  readonly stall?: { readonly since: number; readonly reason: string } | null;
}

export interface DispatchStateEvent {
  readonly type: typeof DISPATCH_STATE_EVENT;
  readonly pluginId: string;
  readonly state: DispatchStateView;
}

/**
 * 派活通知的全部种类，只在这一处列。壳按这张表放行，表外的种类在壳里就被丢掉、界面收不到；
 * 派活插件新加一种通知要同时加进来，tests/unit/dispatch-notice-kinds.test.ts 会扫插件源码对账。
 */
export const DISPATCH_NOTICE_KINDS = [
  'tone_blocked',
  'decision_invalid',
  'paused',
  'resumed',
  'read_only',
  'concurrency',
  'plan_merged',
  'plan_discarded',
  'schedule_error',
  'schedule_storage',
  'schedule_running',
  'schedule_skipped',
  'checkpoint_failed',
  'dispatch_rules_blocked',
  'dispatch_rules_missing',
  'dispatch_rules_queued',
  'dispatch_repeated',
  'duty_blocked',
  'model_override',
  'quota_blocked',
  'rest',
  'task_center',
  'task_stopped',
  'worktree_missing',
  'self_release',
  'self_release_done',
  'self_release_failed',
  'marvis_opened',
  'marvis_problem',
  'dispatch_exit_redispatch',
  'dispatch_exit_stuck',
  'dispatch_exit_lost',
  'center_renew_skipped',
  'center_lost',
  'center_stuck',
  'center_no_progress',
  'center_hung',
  'slot_filled',
  'member_failed',
  'queue_low',
  'watch_alert',
  'watch_decision_stop',
] as const;

export type DispatchNoticeKind = (typeof DISPATCH_NOTICE_KINDS)[number];

export interface DispatchNoticeEvent {
  readonly type: typeof DISPATCH_NOTICE_EVENT;
  readonly pluginId: string;
  readonly kind: DispatchNoticeKind;
  readonly message: string;
  readonly details?: readonly string[];
  readonly at: number;
}

export interface TaskBoardStateEvent {
  readonly type: typeof TASK_BOARD_STATE_EVENT;
  readonly pluginId: string;
  readonly state: TaskBoardStateView;
}

export interface TaskBoardLogEvent {
  readonly type: typeof TASK_BOARD_LOG_EVENT;
  readonly pluginId: string;
  readonly log: TaskBoardLogView;
}

export type DispatchEvent = DispatchStateEvent | DispatchNoticeEvent;
export type TaskBoardEvent = TaskBoardStateEvent | TaskBoardLogEvent;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim() !== '';
}

function isStringArray(value: unknown): value is readonly string[] {
  return Array.isArray(value) && value.every((item: unknown) => typeof item === 'string');
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

/** 派活状态里那份出新版是不是这个样子：界面只认长得对的。 */
export function isSelfReleaseView(value: unknown): value is SelfReleaseView {
  return (
    isRecord(value) &&
    (value['status'] === 'running' || value['status'] === 'done' || value['status'] === 'failed') &&
    isFiniteNumber(value['startedAt']) &&
    (value['finishedAt'] === null || isFiniteNumber(value['finishedAt'])) &&
    typeof value['version'] === 'string' &&
    typeof value['failedStep'] === 'string' &&
    typeof value['logFile'] === 'string' &&
    typeof value['queued'] === 'boolean' &&
    isStringArray(value['taskIds'])
  );
}

function isDecisionConfidence(value: unknown): value is DecisionConfidence {
  return value === 'certain' || value === 'likely' || value === 'unsure';
}

function isDecisionOption(value: unknown): value is DecisionOptionView {
  if (!isRecord(value)) {
    return false;
  }
  return (
    isNonEmptyString(value['id']) &&
    isNonEmptyString(value['label']) &&
    isStringArray(value['files']) &&
    isFiniteNumber(value['estimateMinutes']) &&
    typeof value['reversible'] === 'boolean' &&
    isDecisionConfidence(value['confidence']) &&
    typeof value['recommended'] === 'boolean'
  );
}

export function parseDecisionOption(value: unknown): DecisionOptionView | null {
  return isDecisionOption(value) ? value : null;
}

export function isSubmittableDecision(value: unknown): boolean {
  if (!isRecord(value)) {
    return false;
  }
  const options = value['options'];
  if (!Array.isArray(options) || options.length === 0 || !options.every(isDecisionOption)) {
    return false;
  }
  const recommended = options.filter((option) => option.recommended);
  return (
    recommended.length === 1 && options.every((option) => isDecisionConfidence(option.confidence))
  );
}

function isTaskView(value: unknown): value is TaskView {
  if (!isRecord(value)) {
    return false;
  }
  const statuses: readonly TaskStatus[] = ['queued', 'blocked', 'running', 'done', 'cancelled'];
  return (
    isNonEmptyString(value['id']) &&
    isNonEmptyString(value['title']) &&
    typeof value['groupId'] === 'string' &&
    isStringArray(value['memberIds']) &&
    statuses.includes(value['status'] as TaskStatus) &&
    isStringArray(value['sessionIds']) &&
    typeof value['text'] === 'string' &&
    (value['decisionId'] === null || isNonEmptyString(value['decisionId'])) &&
    isFiniteNumber(value['createdAt'])
  );
}

function isLogView(value: unknown): value is TaskBoardLogView {
  if (!isRecord(value)) {
    return false;
  }
  const kinds: readonly string[] = [
    'static_loaded',
    'dynamic_loaded',
    'handoff',
    'decision',
    'usage',
  ];
  return (
    isNonEmptyString(value['id']) &&
    typeof value['taskId'] === 'string' &&
    typeof value['sessionId'] === 'string' &&
    kinds.includes(String(value['kind'])) &&
    typeof value['text'] === 'string' &&
    isFiniteNumber(value['at'])
  );
}

function isDecisionView(value: unknown): value is DecisionGateView {
  if (!isRecord(value)) {
    return false;
  }
  return (
    isNonEmptyString(value['id']) &&
    isNonEmptyString(value['taskId']) &&
    typeof value['question'] === 'string' &&
    (value['status'] === 'open' || value['status'] === 'resolved') &&
    Array.isArray(value['options']) &&
    value['options'].every(isDecisionOption) &&
    (value['selectedOptionId'] === null || isNonEmptyString(value['selectedOptionId'])) &&
    isFiniteNumber(value['createdAt']) &&
    typeof value['submittable'] === 'boolean'
  );
}

function isUsageView(value: unknown): value is UsageByGroupView {
  if (!isRecord(value)) {
    return false;
  }
  return (
    typeof value['groupId'] === 'string' &&
    isNonEmptyString(value['day']) &&
    isNonEmptyString(value['memberId']) &&
    isFiniteNumber(value['used']) &&
    isFiniteNumber(value['size']) &&
    isFiniteNumber(value['cost'])
  );
}

export function parseDispatchEvent(value: unknown): DispatchEvent | null {
  if (!isRecord(value) || !isNonEmptyString(value['pluginId'])) {
    return null;
  }
  const pluginId = value['pluginId'];
  if (value['type'] === DISPATCH_NOTICE_EVENT) {
    const kinds: readonly string[] = DISPATCH_NOTICE_KINDS;
    if (
      !kinds.includes(String(value['kind'])) ||
      !isNonEmptyString(value['message']) ||
      !isFiniteNumber(value['at'])
    ) {
      return null;
    }
    return {
      type: DISPATCH_NOTICE_EVENT,
      pluginId,
      kind: value['kind'] as DispatchNoticeEvent['kind'],
      message: value['message'],
      ...(isStringArray(value['details']) ? { details: value['details'] } : {}),
      at: value['at'],
    };
  }
  if (value['type'] !== DISPATCH_STATE_EVENT || !isRecord(value['state'])) {
    return null;
  }
  const state = value['state'];
  if (
    typeof state['paused'] !== 'boolean' ||
    typeof state['readOnly'] !== 'boolean' ||
    !isStringArray(state['readOnlyStoppedMembers']) ||
    !(state['pauseStartedAt'] === null || isFiniteNumber(state['pauseStartedAt'])) ||
    !isStringArray(state['queuedTasks']) ||
    !isNonEmptyString(state['mcpServerName'])
  ) {
    return null;
  }
  return { type: DISPATCH_STATE_EVENT, pluginId, state: state as unknown as DispatchStateView };
}

export function parseTaskBoardEvent(value: unknown): TaskBoardEvent | null {
  if (!isRecord(value) || !isNonEmptyString(value['pluginId'])) {
    return null;
  }
  const pluginId = value['pluginId'];
  if (value['type'] === TASK_BOARD_LOG_EVENT) {
    return isLogView(value['log'])
      ? { type: TASK_BOARD_LOG_EVENT, pluginId, log: value['log'] }
      : null;
  }
  if (value['type'] !== TASK_BOARD_STATE_EVENT || !isRecord(value['state'])) {
    return null;
  }
  const state = value['state'];
  if (
    !Array.isArray(state['tasks']) ||
    !state['tasks'].every(isTaskView) ||
    !Array.isArray(state['decisions']) ||
    !state['decisions'].every(isDecisionView) ||
    !Array.isArray(state['logs']) ||
    !state['logs'].every(isLogView) ||
    !Array.isArray(state['usageByGroup']) ||
    !state['usageByGroup'].every(isUsageView)
  ) {
    return null;
  }
  return { type: TASK_BOARD_STATE_EVENT, pluginId, state: state as unknown as TaskBoardStateView };
}
