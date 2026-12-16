/**
 * 审批队列服务（审批插件提供）：各对话里等你批准的和最近定下的卡。群插件拿它在群列表上标「N 件待批」。
 */
import { APPROVAL_KEYS, type QuestionField } from '@feng/contracts';
import { serviceRef } from '../define';
import { createStore, type ReadonlyStore } from '../kit/store';

export { APPROVAL_KEYS, type QuestionField };

export type ApprovalStatus = 'pending' | 'approved' | 'rejected' | 'withdrawn' | 'auto' | 'expired';

export interface ApprovalCard {
  readonly approvalId: string;
  /** 审批插件那边的对话号：批准、拒绝时原样带回。 */
  readonly queueId: string;
  readonly status: ApprovalStatus;
  readonly category: string;
  readonly command: string;
  readonly paths: readonly string[];
  /** 合进来的每一件：原始命令和它要动的路径。 */
  readonly mergedItems?: readonly { readonly command: string; readonly paths: readonly string[] }[];
  readonly workCopy: string;
  readonly reversible: boolean;
  readonly why: string;
  readonly ifNot: string;
  readonly alternative: string;
  readonly memberId: string;
  /** 群对话号：这张卡出在哪个对话里。 */
  readonly conversationId: string;
  readonly toolCallId: string;
  readonly title: string;
  /** 禁止改文件期间送来的签条；退出后仍保留。 */
  readonly readOnly?: boolean;
  readonly readOnlyExited?: boolean;
  /** 风重启时还没定，读回来就标成已失效的卡。 */
  readonly restarted?: boolean;
  readonly reason: string;
  /** 谁定的这张卡：用户点的「你」、管家代批的「管家」、只读自动放行的「自动放行」；撤回、失效的没有。 */
  readonly decidedBy?: string;
  /** 同类动作并到这张卡上的件数（含第一件）。 */
  readonly merged?: number;
  /** 成员问你问题时要填的几栏；没有就是只问同不同意。 */
  readonly questionFields?: readonly QuestionField[];
  /** 问答卡到点静默跳过的时刻；设置里秒数为 0（一直等）时没有。 */
  readonly skipAt?: number;
  readonly createdAt: number;
  readonly updatedAt: number;
}

/** S22 计划卡：后端 plans 里的一件待点头计划。 */
export interface PlanCardData {
  readonly id: string;
  readonly queueId: string;
  readonly taskId: string;
  readonly goal: string;
  readonly memberId: string;
  readonly steps: readonly string[];
  readonly held: readonly unknown[];
  readonly approved: boolean;
  readonly revised: boolean;
  /** 「不做了」：计划整个不要了，不再让成员重拆（也记 revised，不算待批）。 */
  readonly dropped?: boolean;
  /** 风重启时还没点头的计划：提它的成员那一轮断了，不能再批。 */
  readonly expired?: boolean;
  readonly at: number;
  readonly approvedAt: number;
}

export interface ApprovalData {
  /** 审批插件的对话号 → 那个对话的审批卡。 */
  readonly approvals: Readonly<Record<string, readonly ApprovalCard[]>>;
  /** 审批插件的对话号 → 那个对话的计划卡。 */
  readonly plans: Readonly<Record<string, readonly PlanCardData[]>>;
}

export const EMPTY_APPROVALS: ApprovalData = { approvals: {}, plans: {} };

export interface ApprovalQueueService {
  readonly store: ReadonlyStore<ApprovalData>;
}

export const APPROVALS = serviceRef<ApprovalQueueService>('approvals.queue');

/** 服务没接上时用的空仓库。 */
export const EMPTY_APPROVALS_STORE: ReadonlyStore<ApprovalData> = createStore(
  () => EMPTY_APPROVALS,
);

export function allCards(data: ApprovalData): readonly ApprovalCard[] {
  return Object.values(data.approvals).flat();
}

/** 成员问你问题的卡（问答卡）：和危险动作同一张签条，类别是 question。 */
export function isQuestionCard(card: Pick<ApprovalCard, 'category'>): boolean {
  return card.category === 'question';
}

/** 会话等你回答问答卡时，左栏行和对话头旁写的状态。 */
export const AWAITING_INPUT_LABEL = '需要您的输入';

/**
 * 有问答卡等你回答的群会话号（卡上的 conversationId）。左栏行、对话头据此标「需要您的输入」；
 * 审批插件没装时数据是空的，一个都没有。
 */
export function sessionsAwaitingInput(data: ApprovalData): ReadonlySet<string> {
  return new Set(
    allCards(data)
      .filter((card) => card.status === 'pending' && isQuestionCard(card))
      .map((card) => card.conversationId)
      .filter((id) => id !== ''),
  );
}

/** 等你批准的卡：新来的在上面。 */
export function pendingCards(data: ApprovalData): readonly ApprovalCard[] {
  return allCards(data)
    .filter((card) => card.status === 'pending')
    .sort((left, right) => right.createdAt - left.createdAt);
}

/** 最近定下来的卡（批了、没批、自动放行、撤回、失效），新的在上面。 */
export function decidedCards(data: ApprovalData, limit = 5): readonly ApprovalCard[] {
  return allCards(data)
    .filter((card) => card.status !== 'pending')
    .sort((left, right) => right.updatedAt - left.updatedAt)
    .slice(0, limit);
}

export function cardFor(data: ApprovalData, approvalId: string): ApprovalCard | null {
  return allCards(data).find((card) => card.approvalId === approvalId) ?? null;
}

export function allPlans(data: ApprovalData): readonly PlanCardData[] {
  return Object.values(data.plans ?? {}).flat();
}

/** 等你点头的计划；「接着改」退回的、重启后失效的不再算待批。 */
export function pendingPlans(data: ApprovalData): readonly PlanCardData[] {
  return allPlans(data)
    .filter((plan) => !plan.approved && !plan.revised && plan.expired !== true)
    .sort((left, right) => right.at - left.at);
}

/** 这件任务最近的一份计划，不管定没定；一份都没有返回 null。 */
export function latestPlanFor(data: ApprovalData, taskId: string): PlanCardData | null {
  return (
    allPlans(data)
      .filter((plan) => plan.taskId === taskId)
      .sort((left, right) => right.at - left.at)[0] ?? null
  );
}

/** 时间线里的计划项用 taskId 与后端的计划对齐。 */
export function planFor(data: ApprovalData, taskId: string): PlanCardData | null {
  return pendingPlans(data).find((plan) => plan.taskId === taskId) ?? null;
}
