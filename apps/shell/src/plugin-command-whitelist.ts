/**
 * 外壳的派活规则 / 管家插件命令白名单。
 * 纯校验放在这里，主进程用它挡非法 op，单测直接测这两份清单，避免白名单与插件指令集走散。
 */
import type { DispatchRulesOp, MemberFengOp } from '@feng/contracts';

export const DISPATCH_RULES_COMMAND_OPS: readonly DispatchRulesOp[] = [
  'get',
  'set',
  'plan',
  'preflight',
];

export type DispatchRulesCommandOp = (typeof DISPATCH_RULES_COMMAND_OPS)[number];

export function isDispatchRulesCommandOp(value: unknown): value is DispatchRulesCommandOp {
  return DISPATCH_RULES_COMMAND_OPS.some((op) => op === value);
}

/** 风成员插件：读系统提示词、改其中一段、恢复默认、回到上一版；列出 MCP 服务器、开关其中一台。 */
export const MEMBER_FENG_COMMAND_OPS: readonly MemberFengOp[] = [
  'get',
  'set',
  'reset',
  'restore',
  'mcpGet',
  'mcpSet',
];

export function isMemberFengCommandOp(value: unknown): value is MemberFengOp {
  return MEMBER_FENG_COMMAND_OPS.some((op) => op === value);
}

/** Marvis 成员插件：只有「用风打开 Marvis」一个动作。 */
export const MEMBER_MARVIS_COMMAND_OPS = ['open'] as const;

export function isMemberMarvisCommandOp(
  value: unknown,
): value is (typeof MEMBER_MARVIS_COMMAND_OPS)[number] {
  return MEMBER_MARVIS_COMMAND_OPS.some((op) => op === value);
}

/** 体检插件：runHealthCheck 重查，latest 取壳里存的最近一份。 */
export const HEALTH_COMMAND_OPS = ['runHealthCheck', 'latest'] as const;

export type HealthCommandOp = (typeof HEALTH_COMMAND_OPS)[number];

export function isHealthCommandOp(value: unknown): value is HealthCommandOp {
  return HEALTH_COMMAND_OPS.some((op) => op === value);
}

/**
 * 任务清单：界面要快照、任务中心动作（center，具体能做哪些见 TASK_CENTER_USER_ACTIONS）、交接导出和交付文件。
 * 排活、定夺、改任务由别的插件和调度发，不从界面直接发（只允许指定调度改任务）。
 */
export const TASK_BOARD_COMMAND_OPS = ['state', 'center', 'exportHandoff', 'deliveryFile'] as const;

/**
 * 任务中心里界面能发的动作：发新任务、取消、放回排队、重新打开、翻看已结束，
 * 停住的件接着派、按编号查已结束的件（「自动派给成员」开关已去掉，pause、resume 不再放行），
 * 外加看门狗预警时本人处置（继续等、停掉这条命令、停掉会话），
 * 以及「工作统计与导出」那三个按钮要的三份报告全文（report 只读，按 kind 现算，不写库）。
 * 主进程只转这几个，并且不带身份，身份由后端按 role user 卡。
 */
export const TASK_CENTER_USER_ACTIONS = [
  'state',
  'publish',
  'cancel',
  'reassign',
  'reopen',
  'finishedPage',
  'watchDecision',
  'report',
  'release',
  'lookup',
] as const;

/** 工作统计与导出那三个按钮：只读导出三份报告，kind 只认这三种。 */
export const TASK_CENTER_REPORT_KINDS = ['handoff', 'changes', 'diary'] as const;

export type TaskCenterReportKind = (typeof TASK_CENTER_REPORT_KINDS)[number];

/** 看门狗处置只认这四种；顺延时长和留言不从界面收，跟后台默认。 */
const WATCH_DECISIONS: readonly string[] = [
  'continue',
  'stop_command',
  'stop_session',
  'retry_request',
];

/** 按编号查已结束的件，一次最多查这些，免得界面拿超长编号表把回包撑大。 */
const LOOKUP_MAX_IDS = 200;

export type TaskCenterUserAction = (typeof TASK_CENTER_USER_ACTIONS)[number];

export function isTaskCenterUserAction(value: unknown): value is TaskCenterUserAction {
  return TASK_CENTER_USER_ACTIONS.some((action) => action === value);
}

/** 按动作只挑白名单字段，别的字段（memberId、actor、role 这类）一律丢掉。 */
export function taskCenterUserInput(
  action: TaskCenterUserAction,
  input: unknown,
): Record<string, unknown> {
  const record: Record<string, unknown> =
    input !== null && typeof input === 'object' && !Array.isArray(input)
      ? (input as Record<string, unknown>)
      : {};
  const pickString = (key: string): string | undefined => {
    const value = record[key];
    return typeof value === 'string' ? value.trim() : undefined;
  };
  const pickInt = (key: string, fallback: number): number => {
    const value = record[key];
    return typeof value === 'number' && Number.isInteger(value) && value > 0 ? value : fallback;
  };
  switch (action) {
    case 'publish': {
      const picked: Record<string, unknown> = {};
      const title = pickString('title');
      const goal = pickString('goal');
      if (title !== undefined) picked['title'] = title;
      if (goal !== undefined) picked['goal'] = goal;
      return picked;
    }
    case 'cancel': {
      const picked: Record<string, unknown> = {};
      const taskId = pickString('taskId');
      const reason = pickString('reason');
      if (taskId !== undefined) picked['taskId'] = taskId;
      if (reason !== undefined) picked['reason'] = reason;
      return picked;
    }
    case 'reassign':
    case 'reopen':
    case 'release': {
      const taskId = pickString('taskId');
      return taskId !== undefined ? { taskId } : {};
    }
    case 'lookup': {
      // 只读查件：只收编号数组，空的、非字符串的、超过上限的都不带下去，让任务中心自己按空表回。
      const raw = record['taskIds'];
      if (!Array.isArray(raw)) return {};
      const ids = raw
        .filter((id): id is string => typeof id === 'string' && id.trim() !== '')
        .map((id) => id.trim())
        .slice(0, LOOKUP_MAX_IDS);
      return ids.length > 0 ? { taskIds: ids } : {};
    }
    case 'watchDecision': {
      const picked: Record<string, unknown> = {};
      const taskId = pickString('taskId');
      const decision = pickString('decision');
      if (taskId !== undefined) picked['taskId'] = taskId;
      if (decision !== undefined && WATCH_DECISIONS.includes(decision)) {
        picked['decision'] = decision;
      }
      if (typeof record['requeue'] === 'boolean') picked['requeue'] = record['requeue'];
      return picked;
    }
    case 'finishedPage': {
      const page = Math.min(pickInt('page', 1), 1000);
      const pageSize = Math.min(pickInt('pageSize', 20), 50);
      return { page, pageSize };
    }
    case 'report': {
      // 只读导出：只收 kind，文件名、保存路径、身份这类字段一律丢掉；不认识的 kind 不带下去，让任务中心回它那句原因。
      const kind = pickString('kind');
      const known = TASK_CENTER_REPORT_KINDS.find((each) => each === kind);
      return known === undefined ? {} : { kind: known };
    }
    default:
      return {};
  }
}

export type TaskBoardCommandOp = (typeof TASK_BOARD_COMMAND_OPS)[number];

export function isTaskBoardCommandOp(value: unknown): value is TaskBoardCommandOp {
  return TASK_BOARD_COMMAND_OPS.some((op) => op === value);
}

/** 管家插件的三个指令；带密钥的问话仍走 HOST_BUTLER_ASK_CHANNEL，不经过本白名单。 */
export const BUTLER_COMMAND_OPS = ['ask', 'confirm', 'cancel'] as const;

export type ButlerCommandOp = (typeof BUTLER_COMMAND_OPS)[number];

export function isButlerCommandOp(value: unknown): value is ButlerCommandOp {
  return BUTLER_COMMAND_OPS.some((op) => op === value);
}

/** Gemini 桥接：界面问连接状态、改「用完删掉会话」开关；问话与回执只给任务中心 MCP，不对界面开放。 */
export const GEMINI_BRIDGE_COMMAND_OPS = ['status', 'set-keep-chats'] as const;

export type GeminiBridgeCommandOp = (typeof GEMINI_BRIDGE_COMMAND_OPS)[number];

export function isGeminiBridgeCommandOp(value: unknown): value is GeminiBridgeCommandOp {
  return GEMINI_BRIDGE_COMMAND_OPS.some((op) => op === value);
}

/**
 * 模型服务命令白名单：setKey 因带密钥明文只在外壳办，其余七条经基座转给插件。
 * 八条都登记在这里，让主进程先按旧口径挡掉不认识的 op，再决定本地办还是转交。
 * fengLaunch 是重连后外壳叫插件重算风模型启动配置的命令。
 */
export const MODEL_SERVICES_COMMAND_OPS = [
  'list',
  'save',
  'remove',
  'setKey',
  'clearKey',
  'test',
  'choose',
  'fengLaunch',
] as const;

export type ModelServicesCommandOp = (typeof MODEL_SERVICES_COMMAND_OPS)[number];

export function isModelServicesCommandOp(value: unknown): value is ModelServicesCommandOp {
  return MODEL_SERVICES_COMMAND_OPS.some((op) => op === value);
}
