import { CORE_PLUGIN_IDS, PROTECTED_PLUGIN_IDS } from '@feng/contracts';
import type { IconName } from '../../host/kit/icons';

/**
 * 插件中心的纯函数：分类归属、搜索筛选、打开以后那条提示条怎么写、「去看看」去哪。
 * 规格见记忆仓库 项目/风/调研/界面参考/插件中心/插件中心.md 3.2、3.3、3.4。
 */

export interface CatalogRow {
  readonly pluginId: string;
  readonly title: string;
  readonly summary?: string;
  readonly category?: string;
  readonly requires: readonly string[];
}

/** 能开关的分类，从上到下；清单里写的分类名照这几个认。 */
export const SWITCH_CATEGORIES = ['工作台', '接外部服务', '成员', '维护', '开发用'] as const;
/** 清单没写分类、或写了不认得的（用户自装的）：有这种插件时才显示。 */
export const OTHER_CATEGORY = '其他';
/** 随风一起的基础插件：只读，没有开关。 */
export const CORE_CATEGORY = '随风一起';
/** 默认收起的两组。 */
export const COLLAPSED_CATEGORIES: readonly string[] = ['开发用', CORE_CATEGORY];

/** 主程序不在插件目录里，名字和说明只在这里。 */
export const CORE_APP_ROW: CatalogRow = {
  pluginId: 'core',
  title: '主程序',
  requires: [],
  summary: '风本身：窗口、托盘、启动、更新和装插件都靠它。',
};

export function isCorePlugin(pluginId: string): boolean {
  return pluginId === 'core' || CORE_PLUGIN_IDS.includes(pluginId);
}

/** 停用表里写了也不作数的几个：安全模式要保留，旧版关过也照样跑着。 */
export function isProtectedPlugin(pluginId: string): boolean {
  return pluginId === 'core' || PROTECTED_PLUGIN_IDS.includes(pluginId);
}

/** 一个插件归哪一组。 */
export function categoryOf(row: CatalogRow): string {
  if (isCorePlugin(row.pluginId)) return CORE_CATEGORY;
  const named = row.category ?? '';
  return (SWITCH_CATEGORIES as readonly string[]).includes(named) ? named : OTHER_CATEGORY;
}

/** 分类里的先后，照规格 3.2 分类表；表里没有的排在后面，按名字排。 */
export const PLUGIN_ORDER: readonly string[] = [
  'memory',
  'knowledge',
  'canvas',
  'quick-memo',
  'schedule',
  'projects',
  'my-resources',
  'gemini-bridge',
  'magpie-agent',
  'member-antigravity',
  'member-claude',
  'member-codex',
  'member-marvis',
  'member-feng',
  'session-cleanup',
  'leak-check',
  'sample-panel',
];

/** 一组里的先后：表里的按表，表外的排后面按名字。 */
export function sortInCategory(rows: readonly CatalogRow[]): readonly CatalogRow[] {
  const rank = (row: CatalogRow): number => {
    const at = PLUGIN_ORDER.indexOf(row.pluginId);
    return at === -1 ? PLUGIN_ORDER.length : at;
  };
  return [...rows].sort(
    (a, b) => rank(a) - rank(b) || a.title.localeCompare(b.title, 'zh-Hans-CN'),
  );
}

/** 分好的组：照固定顺序，「其他」排在开发用前面，「随风一起」最后；空组不出。 */
export function groupRows(
  rows: readonly CatalogRow[],
): readonly { readonly name: string; readonly rows: readonly CatalogRow[] }[] {
  const order = ['工作台', '接外部服务', '成员', '维护', OTHER_CATEGORY, '开发用', CORE_CATEGORY];
  return order
    .map((name) => ({
      name,
      rows: sortInCategory(rows.filter((row) => categoryOf(row) === name)),
    }))
    .filter((group) => group.rows.length > 0);
}

/** 页顶搜索：按名字和一句说明筛，不分大小写；空词不筛。 */
export function filterRows(rows: readonly CatalogRow[], query: string): readonly CatalogRow[] {
  const term = query.trim().toLowerCase();
  if (term === '') return rows;
  return rows.filter((row) =>
    [row.title, row.summary ?? ''].some((text) => text.toLowerCase().includes(term)),
  );
}

/** 目录里的几行加上主程序；目录里没有主程序时补上。 */
export function withCoreApp(rows: readonly CatalogRow[]): readonly CatalogRow[] {
  return rows.some((row) => row.pluginId === 'core') ? rows : [...rows, CORE_APP_ROW];
}

/**
 * 每个插件自己的图标（走查 82）：和左栏入口同一套（各插件 app.page 里写的 icon、App.tsx 里记忆和定时那两条）。
 * 插件关着时左栏没有它的入口、读不到它写的图标，所以照抄在这里；model.test.ts 去插件源码里核对抄得对不对。
 * 没有左栏入口的插件不编图标，统一用占位符号 PLACEHOLDER_ICON。
 */
export const PLUGIN_ICONS: Readonly<Record<string, IconName>> = {
  memory: 'brain',
  knowledge: 'books',
  canvas: 'board',
  'quick-memo': 'pencil',
  schedule: 'clock',
  projects: 'branch',
  'my-resources': 'shieldCheck',
  novel: 'pencil',
  'gemini-bridge': 'globe',
  'task-board': 'list',
};

/** 没有自己图标的插件统一用这个：一块拼图，就是「一个插件」的意思。 */
export const PLACEHOLDER_ICON: IconName = 'puzzle';

/** 成员插件管着的成员编号里取第一个，用来找这个成员的官方图标（kit/member-icons）。 */
export function memberOfPlugin(pluginId: string): string {
  return MEMBER_PLUGIN_MEMBERS[pluginId]?.[0] ?? '';
}

/** 一个插件在列表和详情里用哪个图标。 */
export function pluginIconOf(pluginId: string): IconName {
  return PLUGIN_ICONS[pluginId] ?? PLACEHOLDER_ICON;
}

/**
 * 插件自己的设置不放设置页、放进插件中心它的详情里（走查 60）：
 * Magpie 换模型的「插件文件夹位置」，清理帮手对话插件放进 settings.section 的那一节。
 */
export const PLUGIN_DETAIL_SETTINGS: readonly string[] = ['magpie-agent', 'session-cleanup'];

/** 打开以后去哪看：左栏入口、插件中心里它的详情、设置页「成员」；开发用的不出入口。 */
export type OpenedPlace =
  | { readonly kind: 'side'; readonly pluginId: string }
  | { readonly kind: 'detail'; readonly pluginId: string }
  | { readonly kind: 'section'; readonly section: string; readonly settingKey: string }
  | { readonly kind: 'member' };

/** 开了以后在左栏插件组出入口的插件。 */
export const SIDE_PLUGINS: readonly string[] = [
  'memory',
  'knowledge',
  'canvas',
  'quick-memo',
  'schedule',
  'projects',
  'my-resources',
  'gemini-bridge',
];

export function openedPlace(pluginId: string): OpenedPlace | null {
  if (SIDE_PLUGINS.includes(pluginId)) return { kind: 'side', pluginId };
  if (PLUGIN_DETAIL_SETTINGS.includes(pluginId)) return { kind: 'detail', pluginId };
  if (pluginId.startsWith('member-')) return { kind: 'member' };
  return null;
}

/** 打开没有连带的插件后页顶那句；没有去处（开发用、其他）回空串，不出提示。 */
export function openedNoticeText(title: string, place: OpenedPlace | null): string {
  if (place === null) return '';
  if (place.kind === 'side') return `已打开「${title}」，入口在左栏插件组最下面`;
  if (place.kind === 'detail') return `已打开「${title}」，设置在它的详情里`;
  if (place.kind === 'section') return `已打开「${title}」，设置在设置页「${place.section}」一节`;
  return `已打开「${title}」，在设置页「成员」里`;
}

/** 开关写不上时这一行下面那句。 */
export function switchFailureText(off: boolean, reason: string): string {
  const trimmed = reason.trim().replace(/[。.！!；;，,\s]+$/u, '');
  return `${off ? '没关掉' : '没打开'}：${trimmed === '' ? '设置没存上' : trimmed}`;
}

/** 停用表里改几个：关的放进去，开的拿出来。 */
export function nextDisabled(
  disabled: readonly string[],
  pluginIds: readonly string[],
  off: boolean,
): readonly string[] {
  const rest = disabled.filter((id) => !pluginIds.includes(id));
  return off ? [...rest, ...pluginIds] : rest;
}

/**
 * 成员插件管着哪几个成员（任务中心里领活记的成员编号）。关掉插件，这些成员手上的活会停。
 * 编号照各插件源码里的成员编号写；对不上时 model.test.ts 会去插件源码里核出来。
 */
export const MEMBER_PLUGIN_MEMBERS: Readonly<Record<string, readonly string[]>> = {
  'member-claude': ['claude'],
  'member-codex': ['codex'],
  'member-feng': ['feng'],
  'member-marvis': ['marvis'],
  'member-antigravity': ['antigravity', 'antigravity-claude'],
};

/** 关掉这个插件会停下几件在做的活：按它管的成员把任务中心里在做的件数加起来；不是成员插件为 0。 */
export function busyCountOf(pluginId: string, running: Readonly<Record<string, number>>): number {
  return (MEMBER_PLUGIN_MEMBERS[pluginId] ?? []).reduce(
    (sum, memberId) => sum + (running[memberId] ?? 0),
    0,
  );
}

/** 关成员插件前就地问的那句：手上有活才问；同时有连带的，两件事一起说。 */
export function stopAskText(
  title: string,
  busy: number,
  others: readonly { readonly title: string }[],
  joined: string,
): string {
  const work = busy > 0 ? `「${title}」手上还有 ${String(busy)} 件在做，关掉会停下这些活` : '';
  const deps = others.length > 0 ? `${joined}靠「${title}」，关掉它会跟着停` : '';
  return [work, deps].filter((part) => part !== '').join('；');
}

/** 就地问的确认按钮：只有手上的活时写「仍然关掉」，有连带时写一起关几个。 */
export function stopConfirmLabel(othersCount: number): string {
  return othersCount > 0 ? `一起关掉 ${String(othersCount + 1)} 个` : '仍然关掉';
}
