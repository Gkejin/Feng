/**
 * 顶栏「待批准 N 件」点了定位哪一件：待批的卡和计划里最新的那一件。
 * 卡交给任务中心对外的口子 task-board.open-approval（有对话号的跳过去，没有的在任务中心就地展开）；
 * 计划照「有新的待批准」提示的做法，在时间线里定位那份计划。
 */

interface CardLike {
  readonly approvalId: string;
  readonly createdAt: number;
}

interface PlanLike {
  readonly taskId: string;
  readonly at: number;
}

export type PendingTarget =
  | { readonly kind: 'card'; readonly approvalId: string }
  | { readonly kind: 'plan'; readonly taskId: string };

export function pendingTarget(
  cards: readonly CardLike[],
  plans: readonly PlanLike[],
): PendingTarget | null {
  const card = cards.reduce<CardLike | null>(
    (best, item) => (best === null || item.createdAt > best.createdAt ? item : best),
    null,
  );
  const plan = plans.reduce<PlanLike | null>(
    (best, item) => (best === null || item.at > best.at ? item : best),
    null,
  );
  if (plan !== null && (card === null || plan.at > card.createdAt)) {
    return { kind: 'plan', taskId: plan.taskId };
  }
  return card === null ? null : { kind: 'card', approvalId: card.approvalId };
}

/** 按钮的读屏名。 */
export function pendingLabel(count: number): string {
  return `待批准 ${count} 件，打开最新一张`;
}
