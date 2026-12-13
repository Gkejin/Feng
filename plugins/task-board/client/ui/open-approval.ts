/**
 * 任务中心对外的口子：别的插件（审批插件顶栏「待批准 N 件」、撤回中心「去批准」）按名字叫任务中心定位某张审批卡。
 * 宿主的 openPage 只能开自己插件的整页，所以由任务中心自己经宿主的服务口子提供：
 *
 *   服务名 task-board.open-approval，形状 { open(approvalId: string): boolean }
 *
 * 调的一方照这个名字和形状写一个本地 serviceRef 去取，不引任务中心的代码；任务中心没装时取到的是 undefined。
 * 有对话号的卡照旧跳到那段对话、在时间线里定位那一步；没有对话号的（守卫、撤回发来的）开任务中心整页，
 * 在「等你处理」那一行下就地展开签条；待批里找不到（已经批完）也开整页，在「等你处理」上方写一句。
 */
import { cardTarget } from './approval-target';

/** 任务中心整页接的焦点前缀：后面跟审批卡编号。 */
export const CENTER_APPROVAL_FOCUS = 'center-approval:';

/** 叫过来的那张卡在待批里找不到时，「等你处理」上方写的话。 */
export const APPROVAL_GONE = '这张卡已经处理过了';

interface CardLike {
  readonly approvalId: string;
  readonly conversationId: string;
}

export type OpenPlan<C> =
  | { readonly kind: 'jump'; readonly card: C }
  | { readonly kind: 'expand' }
  | { readonly kind: 'gone' };

export function openApprovalPlan<C extends CardLike>(
  pending: readonly C[],
  approvalId: string,
): OpenPlan<C> {
  const card = pending.find((item) => item.approvalId === approvalId);
  if (card === undefined) return { kind: 'gone' };
  return cardTarget(card) === 'jump' ? { kind: 'jump', card } : { kind: 'expand' };
}

export interface OpenDeps<C> {
  /** 开任务中心整页；没装上回 false。 */
  readonly openPage: () => boolean;
  readonly focus: (target: string) => void;
  /** 跳到卡所在的对话、在时间线里定位那一步。 */
  readonly jump: (card: C) => void;
}

/** 口子的实现：有对话号的直接跳，别的开整页交给「等你处理」展开或写「已经处理过了」。 */
export function runOpenApproval<C extends CardLike>(
  deps: OpenDeps<C>,
  pending: readonly C[],
  approvalId: string,
): boolean {
  const plan = openApprovalPlan(pending, approvalId);
  if (plan.kind === 'jump') {
    deps.jump(plan.card);
    return true;
  }
  if (!deps.openPage()) return false;
  deps.focus(`${CENTER_APPROVAL_FOCUS}${approvalId}`);
  return true;
}
