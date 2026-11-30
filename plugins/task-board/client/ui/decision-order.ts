import type { DecisionItem } from './session';

export type DecisionOrderItem = Pick<
  DecisionItem,
  'id' | 'taskId' | 'status' | 'createdAt' | 'resolvedAt' | 'resolvedSeq'
>;

/**
 * 当前会话的时间线决策行：未定按提出先后逐张出，已定只取最近一条放最前。
 * 同刻按 resolvedSeq 定先后，不能用数组位置代替后定下的那条。
 */
export function selectSessionDecisions<T extends DecisionOrderItem>(
  decisions: readonly T[],
  inSession: (taskId: string) => boolean,
): { readonly open: T[]; readonly resolved: T[] } {
  const indexed = decisions.map((item, index) => ({ item, index }));
  const open = indexed
    .filter(({ item }) => item.status === 'open' && inSession(item.taskId))
    .sort((left, right) => left.item.createdAt - right.item.createdAt || left.index - right.index)
    .map(({ item }) => item);
  const resolved = indexed
    .filter(({ item }) => item.status === 'resolved' && inSession(item.taskId))
    .sort(
      (left, right) =>
        (right.item.resolvedAt || right.item.createdAt) -
          (left.item.resolvedAt || left.item.createdAt) ||
        right.item.resolvedSeq - left.item.resolvedSeq ||
        right.index - left.index,
    )
    .slice(0, 1)
    .map(({ item }) => item);
  return { open, resolved };
}
