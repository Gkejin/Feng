/** 一轮思考那一行的说法（纯函数）：同一时刻只有一个「思考中…」，想完收成「已思考 N 秒」。 */
import { elapsed, type TimelineItem } from '@host';

/** 这一轮一共想了多久：每段思考各自首尾相减再加起来；还在想的那段数到现在。 */
export function thinkingMs(
  items: readonly Pick<TimelineItem, 'at' | 'updatedAt'>[],
  active: boolean,
  now: number,
): number {
  return items.reduce((sum, item, index) => {
    const last = index === items.length - 1;
    const end = active && last ? Math.max(now, item.updatedAt) : item.updatedAt;
    return sum + Math.max(0, end - item.at);
  }, 0);
}

/** 不到 1 秒的思考想完就不占一行，免得「已思考 0 秒」刷屏；还在想的照样出「思考中…」。 */
export function showThought(ms: number, active: boolean): boolean {
  return active || ms >= 1000;
}

/** 想完的秒数四舍五入（0.9 秒不截成 0 秒）；还在想时只说「思考中…」，不跟着走表。 */
export function thoughtLabel(ms: number, active: boolean): string {
  if (active) {
    return '思考中…';
  }
  const seconds = Math.max(1, Math.round(Math.max(0, ms) / 1000));
  return `已思考 ${elapsed(seconds * 1000)}`;
}
