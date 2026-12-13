/** 浏览器定时器最多能等这么久，再长会当成马上到点。 */
const MAX_TIMER_MS = 2_147_483_647;

/**
 * 撤回中心开着时，最近一个还没到的撤回期限还有多久到（多等 1 毫秒，确保重画时已经过期）；
 * 到点重画一次，把过了期的「撤回…」「预览回到这里」收掉。都过期了或没有记录回 null。
 */
export function msUntilNextDeadline(deadlines: readonly number[], now: number): number | null {
  const future = deadlines.filter((deadline) => deadline > now);
  if (future.length === 0) return null;
  return Math.min(MAX_TIMER_MS, Math.min(...future) - now + 1);
}
