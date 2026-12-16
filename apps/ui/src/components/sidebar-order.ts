/**
 * 左栏底入口分两组（插件中心规格 3.1、3.5）：上面插件组按用户排的顺序（设置键 sidebar.pluginOrder），
 * 下面必备组顺序固定、不进插件组。这里只放纯函数：排序、移动，入口长什么样由 App 和 ShellParts 管。
 */
import { DEFAULT_PLUGIN_ORDER } from '@feng/contracts';

/** 必备组三项的编号，依次是任务中心、插件中心、设置；它们不进插件组，也不写进顺序。 */
export const ESSENTIAL_IDS: readonly string[] = ['page:task-board', 'plugin-center', 'settings'];

/**
 * 顺序里一个都没写时（老用户第一次打开新版）的默认顺序，定义放在契约里：
 * 基座写这一次 sidebar.pluginOrder 时要用同一份，两边各写一份会走散。
 */
export { DEFAULT_PLUGIN_ORDER };

export function isEssentialId(id: string): boolean {
  return ESSENTIAL_IDS.includes(id);
}

/** 设置里读出来的值整理成编号数组：不是数组、不是字符串的项、重复的、必备组的都去掉。 */
export function readPluginOrder(value: unknown): readonly string[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  for (const item of value) {
    if (typeof item !== 'string' || item === '' || isEssentialId(item)) continue;
    seen.add(item);
  }
  return [...seen];
}

/**
 * 一个入口在顺序里排第几：先认它自己的编号；插件的主整页（page:<插件>）还认旧编号 <插件>。
 * 定时任务、资料库原先是命令入口，编号就是插件编号，改成整页后编号变了，存过的顺序照旧算数。
 */
function indexIn(order: readonly string[], id: string): number {
  const own = order.indexOf(id);
  if (own !== -1) return own;
  const legacy = /^page:([^:]+)$/u.exec(id)?.[1];
  return legacy === undefined ? -1 : order.indexOf(legacy);
}

/**
 * 把开着的插件入口按顺序排：顺序里有的按顺序（关过再开回原位置），没有的按默认顺序、
 * 再按出现的先后排在末尾。必备组的入口不进插件组。
 */
export function sortPluginEntries<T extends { readonly id: string }>(
  entries: readonly T[],
  order: readonly string[],
): readonly T[] {
  const rank = (id: string): number => {
    const own = indexIn(order, id);
    if (own !== -1) return own;
    const fallback = indexIn(DEFAULT_PLUGIN_ORDER, id);
    return order.length + (fallback === -1 ? DEFAULT_PLUGIN_ORDER.length : fallback);
  };
  return entries
    .filter((entry) => !isEssentialId(entry.id))
    .map((entry, index) => ({ entry, index, rank: rank(entry.id) }))
    .sort((a, b) => a.rank - b.rank || a.index - b.index)
    .map((item) => item.entry);
}

export type MoveKind = 'up' | 'down' | 'top' | 'bottom';

/**
 * 在显示着的插件组里挪一项，回新的整份顺序：先按显示的样子排好，再把关着的插件
 * 按原来的位置插回去，关过再开还回原处。到顶、到底再挪不动，回 null。
 */
export function movePluginEntry(
  shown: readonly string[],
  order: readonly string[],
  id: string,
  kind: MoveKind,
): readonly string[] | null {
  const from = shown.indexOf(id);
  if (from === -1) return null;
  const last = shown.length - 1;
  const to = kind === 'up' ? from - 1 : kind === 'down' ? from + 1 : kind === 'top' ? 0 : last;
  return moveToIndex(shown, order, id, to);
}

/** 拖到第 to 位（按挪完以后的位置数）；越界、原地、不认得的回 null。 */
export function moveToIndex(
  shown: readonly string[],
  order: readonly string[],
  id: string,
  to: number,
): readonly string[] | null {
  const from = shown.indexOf(id);
  if (from === -1 || to < 0 || to > shown.length - 1 || to === from) return null;
  const next = [...shown];
  next.splice(from, 1);
  next.splice(to, 0, id);
  return mergeHidden(next, order);
}

/** 显示着的新顺序里插回关着的那些：每个关着的跟在它原来前面那个还在的后面。 */
function mergeHidden(shown: readonly string[], order: readonly string[]): readonly string[] {
  const result = [...shown];
  let anchor = -1;
  for (const id of order) {
    if (shown.includes(id)) {
      anchor = result.indexOf(id);
      continue;
    }
    // 旧编号（改成整页前的 <插件>）已经换成显示着的 page:<插件>，不再插回去。
    if (isEssentialId(id) || result.includes(id) || result.includes(`page:${id}`)) continue;
    result.splice(anchor + 1, 0, id);
    anchor += 1;
  }
  return result;
}
