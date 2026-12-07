/**
 * 资料库问答一次找几段：先找 5 段，找满了还能「再多找 5 段」，最多 10 段（跟资料库对外的问法一致）。
 * 找到的比上限少，说明已经找全，不再给这个按钮。
 */

export const ASK_LIMIT = 5;
const ASK_STEP = 5;
const ASK_MAX = 10;

/** 结果头：这次找到几段、一次最多几段。 */
export function resultHead(count: number, limit: number): string {
  return `找到 ${count} 段（一次最多 ${limit} 段）`;
}

export function canFindMore(count: number, limit: number): boolean {
  return count >= limit && limit < ASK_MAX;
}

export function nextLimit(limit: number): number {
  return Math.min(limit + ASK_STEP, ASK_MAX);
}
