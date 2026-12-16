/** M7 审批、闸门与审计契约：手写类型守卫，沿用本包既有写法。 */
import type { QuestionField } from './question-fields.js';

export const APPROVAL_COMMAND_EVENT = 'approvals/command';
export const APPROVAL_STATE_EVENT = 'approvals/state';
export const APPROVAL_NOTICE_EVENT = 'approvals/notice';
export const APPROVAL_DECISION_EVENT = 'approvals/decision';
export const GUARD_COMMAND_EVENT = 'guard/command';
export const GUARD_HIT_EVENT = 'guard/hit';
export const AUDIT_ENTRY_EVENT = 'audit/entry';

/** M10 越界写披露卡沿用 M7 队列，但卡种单独标记，便于界面和审计区分。 */
export const DISCLOSURE_APPROVAL_TYPE = 'disclosure';
/** M12 Marvis 专用成员的等确认卡片，同样走 M7 审批队列。 */
export const MARVIS_CONFIRM_APPROVAL_TYPE = 'marvis_confirm';
export type ApprovalCardType =
  | 'approval'
  | 'guard'
  | 'plan'
  | typeof DISCLOSURE_APPROVAL_TYPE
  | typeof MARVIS_CONFIRM_APPROVAL_TYPE;

/** 审批键位常量先行定义，界面阶段只从契约读取，不在组件里写死键。 */
/** 回车只落在安全动作上；允许/不允许用 Alt+A / Alt+R，绝不让一路回车等于一路批准。 */
export const APPROVAL_KEYS = Object.freeze({
  approve: ['Alt+A'],
  reject: ['Alt+R'],
  edit: ['E'],
  batch: ['Shift+A'],
  safe: ['Enter'],
});

export const APPROVAL_ACTIONS = Object.freeze(['approve', 'reject', 'edit', 'executePlan']);

/**
 * withdrawn：成员已不再等这张卡（本轮结束、被停止或会话关闭），卡留作记录，不能再批。
 * expired：提这张卡的成员进程退出了，卡没人等了，移出队列留作记录，不能再批。
 */
export type ApprovalStatus =
  'pending' | 'approved' | 'rejected' | 'executed' | 'auto' | 'withdrawn' | 'expired';
export type ApprovalSource = 'member' | 'guard' | 'plan';
export type ApprovalActionName = (typeof APPROVAL_ACTIONS)[number];

export interface ApprovalCard {
  readonly id: string;
  readonly taskId: string;
  readonly approvalId: string;
  readonly source: ApprovalSource;
  readonly type?: ApprovalCardType;
  readonly category: string;
  readonly status: ApprovalStatus;
  /** 五样：原始命令、路径集合、影响的工作副本、能不能撤、两行理由和一个替代方案。 */
  readonly command: string;
  readonly paths: readonly string[];
  readonly workCopy: string;
  readonly reversible: boolean;
  readonly why: string;
  readonly ifNot: string;
  readonly alternative: string;
  /** 删除硬清单不提供「本次会话内不再询问」。 */
  readonly sessionSkipAvailable: boolean;
  /** 规范化后绑定到命令+路径+工作副本的 SHA-256。 */
  readonly commandHash: string;
  readonly createdAt: number;
  readonly updatedAt: number;
  readonly reason?: string;
  /** 成员经 ACP 权限请求提出的卡才有下面几项：谁提的、落在哪个群会话、对应哪次工具调用。 */
  readonly memberId?: string;
  readonly conversationId?: string;
  readonly toolCallId?: string;
  /** 成员给这次工具调用起的一句话标题，只作展示，不参与哈希。 */
  readonly title?: string;
  /** ACP 工具类别：read、edit、delete、move、search、execute、think、fetch、other。 */
  readonly toolKind?: string;
  /** 成员问你问题时要填的几栏（从它给的表单拆出来）；没有就是只问同不同意。 */
  readonly questionFields?: readonly QuestionField[];
  /** 问答卡到点静默跳过的时刻（毫秒时间戳，设置里的秒数大于 0 才有）；界面照它写还剩多少秒。 */
  readonly skipAt?: number;
  /** 按会话权限档要你批的理由编号（见 session-scope.ts 的 ScopeAskReason）；不是按档出的卡没有。 */
  readonly scopeReason?: string;
  /** 出卡时这个会话的权限档。 */
  readonly permissionTier?: string;
  /** 给人看的一句：为什么这一步按档位要你批。 */
  readonly scopeNote?: string;
}

export interface ApprovalStateEvent {
  readonly type: typeof APPROVAL_STATE_EVENT;
  readonly pluginId: string;
  readonly state: Record<string, unknown>;
}

export interface ApprovalDecisionEvent {
  readonly type: typeof APPROVAL_DECISION_EVENT;
  readonly pluginId: string;
  readonly approvalId: string;
  readonly allowed: boolean;
  readonly reason?: string;
  /** 规则自动放行（只读、可撤、范围清楚）时为 true；人批的不带这一项。 */
  readonly auto?: boolean;
  /** 回答成员的问题时填的、选的，按表单字段名交回。 */
  readonly answers?: Readonly<Record<string, unknown>>;
}

export interface ApprovalNoticeEvent {
  readonly type: typeof APPROVAL_NOTICE_EVENT;
  readonly pluginId: string;
  readonly taskId: string;
  readonly category: string;
  readonly delayed: boolean;
  readonly message: string;
}

export type GuardCategory = 'delete' | 'push' | 'config' | 'denylist' | 'outbound';

export interface GuardHit {
  readonly id: string;
  readonly taskId: string;
  readonly category: GuardCategory;
  readonly command: string;
  readonly paths: readonly string[];
  readonly rule: string;
  readonly at: number;
}

export interface GuardHitEvent {
  readonly type: typeof GUARD_HIT_EVENT;
  readonly pluginId: string;
  readonly hit: GuardHit;
}

export type AuditKind =
  | 'dispatch'
  | 'task_card'
  | 'approval'
  | 'command'
  | 'path'
  | 'result'
  | 'guard_hit'
  | 'disclosure'
  | 'worktree_blocked'
  | 'binding_mismatch';

export interface AuditEntryEvent {
  readonly type: typeof AUDIT_ENTRY_EVENT;
  readonly pluginId: string;
  readonly taskId: string;
  readonly approvalId: string;
  readonly kind: AuditKind;
  readonly actor: string;
  readonly payload: Record<string, unknown>;
  readonly at: number;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim() !== '';
}

function isStringArray(value: unknown): value is readonly string[] {
  return Array.isArray(value) && value.every((item: unknown) => typeof item === 'string');
}

function isAuditKind(value: unknown): value is AuditKind {
  return (
    value === 'dispatch' ||
    value === 'task_card' ||
    value === 'approval' ||
    value === 'command' ||
    value === 'path' ||
    value === 'result' ||
    value === 'guard_hit' ||
    value === 'disclosure' ||
    value === 'worktree_blocked' ||
    value === 'binding_mismatch'
  );
}

export function isApprovalCard(value: unknown): value is ApprovalCard {
  if (!isRecord(value)) {
    return false;
  }
  return (
    isNonEmptyString(value['id']) &&
    isNonEmptyString(value['taskId']) &&
    isNonEmptyString(value['approvalId']) &&
    isNonEmptyString(value['command']) &&
    isStringArray(value['paths']) &&
    isNonEmptyString(value['workCopy']) &&
    typeof value['reversible'] === 'boolean' &&
    isNonEmptyString(value['why']) &&
    isNonEmptyString(value['ifNot']) &&
    isNonEmptyString(value['alternative']) &&
    typeof value['sessionSkipAvailable'] === 'boolean' &&
    isNonEmptyString(value['commandHash']) &&
    typeof value['createdAt'] === 'number' &&
    typeof value['updatedAt'] === 'number'
  );
}

export function isGuardHit(value: unknown): value is GuardHit {
  if (!isRecord(value)) {
    return false;
  }
  return (
    isNonEmptyString(value['id']) &&
    isNonEmptyString(value['taskId']) &&
    isStringArray(value['paths']) &&
    ['delete', 'push', 'config', 'denylist', 'outbound'].includes(String(value['category'])) &&
    isNonEmptyString(value['command']) &&
    isNonEmptyString(value['rule']) &&
    typeof value['at'] === 'number'
  );
}

export function parseApprovalEvent(
  value: unknown,
): ApprovalStateEvent | ApprovalDecisionEvent | ApprovalNoticeEvent | null {
  if (!isRecord(value) || !isNonEmptyString(value['pluginId'])) {
    return null;
  }
  const common = { pluginId: value['pluginId'] };
  if (value['type'] === APPROVAL_STATE_EVENT) {
    return isRecord(value['state'])
      ? { type: APPROVAL_STATE_EVENT, ...common, state: value['state'] }
      : null;
  }
  if (value['type'] === APPROVAL_DECISION_EVENT) {
    return isNonEmptyString(value['approvalId']) && typeof value['allowed'] === 'boolean'
      ? {
          type: APPROVAL_DECISION_EVENT,
          ...common,
          approvalId: value['approvalId'],
          allowed: value['allowed'],
          ...(typeof value['reason'] === 'string' ? { reason: value['reason'] } : {}),
          ...(value['auto'] === true ? { auto: true } : {}),
        }
      : null;
  }
  if (value['type'] === APPROVAL_NOTICE_EVENT) {
    return isNonEmptyString(value['taskId']) &&
      isNonEmptyString(value['category']) &&
      typeof value['delayed'] === 'boolean' &&
      typeof value['message'] === 'string'
      ? {
          type: APPROVAL_NOTICE_EVENT,
          ...common,
          taskId: value['taskId'],
          category: value['category'],
          delayed: value['delayed'],
          message: value['message'],
        }
      : null;
  }
  return null;
}

export function parseGuardHitEvent(value: unknown): GuardHitEvent | null {
  if (
    !isRecord(value) ||
    value['type'] !== GUARD_HIT_EVENT ||
    !isNonEmptyString(value['pluginId']) ||
    !isGuardHit(value['hit'])
  ) {
    return null;
  }
  return {
    type: GUARD_HIT_EVENT,
    pluginId: value['pluginId'],
    hit: value['hit'],
  };
}

export function parseAuditEntryEvent(value: unknown): AuditEntryEvent | null {
  if (
    !isRecord(value) ||
    value['type'] !== AUDIT_ENTRY_EVENT ||
    !isNonEmptyString(value['pluginId']) ||
    !isNonEmptyString(value['taskId']) ||
    typeof value['approvalId'] !== 'string' ||
    !isAuditKind(value['kind']) ||
    !isNonEmptyString(value['actor']) ||
    !isRecord(value['payload']) ||
    typeof value['at'] !== 'number'
  ) {
    return null;
  }
  return {
    type: AUDIT_ENTRY_EVENT,
    pluginId: value['pluginId'],
    taskId: value['taskId'],
    approvalId: value['approvalId'],
    kind: value['kind'],
    actor: value['actor'],
    payload: value['payload'],
    at: value['at'],
  };
}

export function isApprovalAction(value: unknown): value is ApprovalActionName {
  return APPROVAL_ACTIONS.some((action) => action === value);
}
