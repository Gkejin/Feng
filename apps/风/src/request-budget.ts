// 一件活的请求上限：用到「收尾提醒」那次追加一条用户消息让它收尾；用到「停下」那次要它停手、只写交回报告；
// 之后再给 STOP_GRACE 次写报告，还在调工具就强行结束。数字在 设置.json 的「请求上限」，缺了或写错按 40 / 80。
// 起因：风 2026-11-24 到 11-26 每段对话请求中位数 43 次、最多 532 次，用户嫌请求太多（2026-11-27 批了 40 / 80）。

export interface RequestBudget {
  收尾提醒: number;
  停下: number;
}

export const DEFAULT_REQUEST_BUDGET: RequestBudget = { 收尾提醒: 40, 停下: 80 };

/** 到了「停下」之后再给几次请求写交回报告。 */
export const STOP_GRACE = 3;

export type BudgetAction =
  { kind: 'none' } | { kind: 'wrap-up' | 'stop'; text: string } | { kind: 'end' };

export function wrapUpNudge(used: number, budget: RequestBudget): string {
  return `已用 ${used} 次请求，上限是 ${budget.停下} 次：剩下的改动一次改完、一次验完，然后交回。还要很多步才做得完的，先把做完的部分交回，在报告里写清还差什么。`;
}

export function stopNudge(used: number): string {
  return `请求已用到 ${used} 次，到上限了：不要再调用工具，现在就写交回报告：做完了什么、改了哪些文件、怎么验的、还差什么、下一步从哪接着做。`;
}

const isCount = (value: unknown): value is number =>
  typeof value === 'number' && Number.isInteger(value) && value > 0;

/** 设置里的「请求上限」：两项都是正整数且提醒早于停下才用，否则整项按默认，免得写错一个数就不设防。 */
export function readRequestBudget(raw: unknown): RequestBudget {
  if (typeof raw !== 'object' || raw === null) return DEFAULT_REQUEST_BUDGET;
  const { 收尾提醒, 停下 } = raw as Partial<Record<keyof RequestBudget, unknown>>;
  if (!isCount(收尾提醒) || !isCount(停下) || 收尾提醒 >= 停下) return DEFAULT_REQUEST_BUDGET;
  return { 收尾提醒, 停下 };
}

export interface RequestBudgetGuard {
  /** 记一次请求（智能体每完成一轮调一次），返回这次该做什么。 */
  record(): BudgetAction;
  readonly used: number;
}

export function createRequestBudget(
  budget: RequestBudget = DEFAULT_REQUEST_BUDGET,
): RequestBudgetGuard {
  let used = 0;
  return {
    record(): BudgetAction {
      used += 1;
      if (used === budget.收尾提醒) return { kind: 'wrap-up', text: wrapUpNudge(used, budget) };
      if (used === budget.停下) return { kind: 'stop', text: stopNudge(used) };
      if (used >= budget.停下 + STOP_GRACE) return { kind: 'end' };
      return { kind: 'none' };
    },
    get used() {
      return used;
    },
  };
}
