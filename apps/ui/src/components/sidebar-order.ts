/**
 * 左栏底入口分两组（插件中心规格 3.1、3.5）：上面插件组按用户排的顺序（设置键 sidebar.pluginOrder），
 * 下面必备组顺序固定、不进插件组。这里只放纯函数：排序、移动，入口长什么样由 App 和 ShellParts 管。
 */

/** 必备组三项的编号，依次是任务中心、插件中心、设置；它们不进插件组，也不写进顺序。 */
export const ESSENTIAL_IDS: readonly string[] = ['page:task-board', 'plugin-center', 'settings'];

/**
 * 顺序里一个都没写时（老用户第一次打开新版）的默认顺序：照原来左栏的顺序，
 * 记忆管理、定时任务、资料库、画布；Gemini 和别的新入口排在这几个后面。
 */
export const DEFAULT_PLUGIN_ORDER: readonly string[] = [
  'memory',
  'schedule',
  'knowledge',
  'page:canvas',
  'page:gemini-bridge',
];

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
 * 把开着的插件入口按顺序排：顺序里有的按顺序（关过再开回原位置），没有的按默认顺序、
 * 再按出现的先后排在末尾。必备组的入口不进插件组。
 */
export function sortPluginEntries<T extends { readonly id: string }>(
  entries: readonly T[],
  order: readonly string[],
): readonly T[] {
  const rank = (id: string): number => {
    const own = order.indexOf(id);
    if (own !== -1) return own;
    const fallback = DEFAULT_PLUGIN_ORDER.indexOf(id);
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
    if (isEssentialId(id) || result.includes(id)) continue;
    result.splice(anchor + 1, 0, id);
    anchor += 1;
  }
  return result;
}
