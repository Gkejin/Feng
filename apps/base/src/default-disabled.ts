/**
 * 新装第一次建设置库时写一次默认停用表（插件中心规格 3.7）：成员插件开着，工作台四个、
 * 接外部服务两个、清理帮手对话、两个开发用关着。写一次之后完全照用户的。
 *
 * 判新装不能只看有没有 plugins.disabled：风以前默认全开，从没开关过插件的老用户也没有这个键，
 * 只看它会被当成新装、入口变少。所以还要看设置库里有没有任何一条用户改过的设置（来源 local）。
 * 老用户（有 local 设置）不写停用表，只在第一次打开新版时补一次 sidebar.pluginOrder，
 * 照原来左栏的顺序写一遍。
 *
 * 端到端测试起的新数据目录照旧所有插件开着：launchApp 给 SKIP_DEFAULT_DISABLED_ENV=1，基座跳过这张表。
 */
import {
  DEFAULT_PLUGIN_ORDER,
  DISABLED_PLUGINS_SETTING_KEY,
  SIDEBAR_PLUGIN_ORDER_SETTING_KEY,
  normalizeDisabledPluginIds,
  type SettingsView,
} from '@feng/contracts';
import type { SettingsService } from '@feng/store';

/**
 * 新装默认关着的插件：工作台四个（记忆管理、资料库、画布、定时任务）、接外部服务的两个
 * （Gemini 网页版、Magpie 换模型）、清理帮手对话、两个开发用（卸载检查、示例面板）。
 * 成员插件和基础插件不进这张表。
 */
export const DEFAULT_DISABLED_PLUGIN_IDS: readonly string[] = Object.freeze([
  'memory',
  'knowledge',
  'canvas',
  'schedule',
  'gemini-bridge',
  'magpie-agent',
  'session-cleanup',
  'leak-check',
  'sample-panel',
]);

/** 测试专用开关：设成 1 时基座不写默认停用表，端到端起的新数据目录照旧所有插件开着。 */
export const SKIP_DEFAULT_DISABLED_ENV = 'FENG_SKIP_DEFAULT_DISABLED_PLUGINS';

export function skipsDefaultDisabled(env: NodeJS.ProcessEnv): boolean {
  return env[SKIP_DEFAULT_DISABLED_ENV] === '1';
}

/** 设置库里有没有用户改过的设置（来源 local）。会话级覆盖不写库，不算。 */
export function hasLocalSettings(view: SettingsView): boolean {
  return Object.values(view.origins).some((origin) => origin === 'local');
}

function isLocal(view: SettingsView, key: string): boolean {
  return view.origins[key] === 'local';
}

/** 左栏顺序里记的是入口编号：插件带来的页写成 page:<插件编号>，换回插件编号去查停用清单。 */
export function pluginIdOfOrderEntry(entry: string): string {
  return entry.startsWith('page:') ? entry.slice('page:'.length) : entry;
}

/** 老用户第一次打开新版时写进 sidebar.pluginOrder 的顺序：默认顺序里开着的那些，关着的不写。 */
export function firstPluginOrder(disabledPluginIds: readonly string[]): readonly string[] {
  return DEFAULT_PLUGIN_ORDER.filter(
    (entry) => !disabledPluginIds.includes(pluginIdOfOrderEntry(entry)),
  );
}

export interface FirstRunDefaultPlan {
  /** 要写一次的默认停用表；null 表示这次不动它。 */
  readonly disabled: readonly string[] | null;
  /** 要写一次的左栏顺序；null 表示这次不动它。 */
  readonly pluginOrder: readonly string[] | null;
}

/**
 * 这次启动该写哪些首次默认值，只看设置库的现状和测试开关，不写库。
 * 停用表只在真新装时写一次；左栏顺序只在老用户还没排过顺序时补一次。
 */
export function planFirstRunDefaults(
  view: SettingsView,
  env: NodeJS.ProcessEnv,
): FirstRunDefaultPlan {
  // 合同判定只看视图里的 local 来源；applyFirstRunDefaults 在视图里补上库表的 local 行。
  const localSettings = hasLocalSettings(view);
  const newInstall =
    !skipsDefaultDisabled(env) && !localSettings && !isLocal(view, DISABLED_PLUGINS_SETTING_KEY);
  const disabled = newInstall ? DEFAULT_DISABLED_PLUGIN_IDS : null;
  const needsOrder = localSettings && !isLocal(view, SIDEBAR_PLUGIN_ORDER_SETTING_KEY);
  const disabledIds = normalizeDisabledPluginIds(
    disabled ?? view.values[DISABLED_PLUGINS_SETTING_KEY],
  );
  return {
    disabled,
    pluginOrder: needsOrder ? firstPluginOrder(disabledIds) : null,
  };
}

export interface FirstRunDefaultResult {
  /** 默认停用表这次写没写进去。 */
  readonly disabledWritten: boolean;
  /** 左栏顺序这次写没写进去。 */
  readonly orderWritten: boolean;
}

/** 照计划把首次默认值写进设置库；两个键都写进库以后再启动就不再碰。 */
export function applyFirstRunDefaults(
  settings: Pick<SettingsService, 'all' | 'set'>,
  env: NodeJS.ProcessEnv = process.env,
): FirstRunDefaultResult {
  const plan = planFirstRunDefaults(settings.all(), env);
  const disabledWritten =
    plan.disabled !== null &&
    settings.set(DISABLED_PLUGINS_SETTING_KEY, [...plan.disabled]).applied;
  const orderWritten =
    plan.pluginOrder !== null &&
    settings.set(SIDEBAR_PLUGIN_ORDER_SETTING_KEY, [...plan.pluginOrder]).applied;
  return { disabledWritten, orderWritten };
}
