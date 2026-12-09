import type { ComponentType } from 'react';
import { createStore } from './kit/store';

/**
 * 插件自己的设置搬进自己的页（插件中心规格 3.6）：哪个插件管哪几组设置、搬到哪张页，
 * 以及别处（设置页搜索）要打开那张页并定位到某一项时的待办请求。
 *
 * 设置组的声明由设置插件统一出（plugins/settings/server），声明里不带归属；归属记在这张表里。
 * 插件只能拿到自己那几组：PluginSettings 按插件编号取，取不到别人的。
 */
export const PLUGIN_SETTING_GROUPS: Readonly<Record<string, readonly string[]>> = {
  memory: ['memory', 'memory-sync', 'memory-remote', 'skills', 'review'],
  knowledge: ['knowledge'],
};

/** 搬过去的设置在哪张页：搜索结果行写「在<页名> › 设置」。 */
export const PLUGIN_SETTING_PLACES: Readonly<Record<string, string>> = {
  memory: '记忆页',
  knowledge: '资料库',
};

/** 打开那张页的命令：插件关着时命令表里没有它。 */
export const PLUGIN_SETTING_OPEN_COMMANDS: Readonly<Record<string, string>> = {
  memory: 'memory.open',
  knowledge: 'knowledge.open',
};

/** 这组设置归哪个插件；不归哪个插件（风本身、基础插件的）回空串。 */
export function pluginOfSettingGroup(groupId: string): string {
  for (const [pluginId, groups] of Object.entries(PLUGIN_SETTING_GROUPS)) {
    if (groups.includes(groupId)) return pluginId;
  }
  return '';
}

/** 按插件取它自己的那几组，照声明原来的先后。 */
export function settingGroupsOf<T extends { readonly id: string }>(
  pluginId: string,
  declarations: readonly T[],
): readonly T[] {
  const own = PLUGIN_SETTING_GROUPS[pluginId] ?? [];
  return declarations.filter((declaration) => own.includes(declaration.id));
}

/** 搜索结果行那句：插件开着写在哪张页的设置里，关着写去插件中心打开。 */
export function pluginSettingPlaceText(pluginId: string, enabled: boolean): string {
  const place = PLUGIN_SETTING_PLACES[pluginId] ?? '插件页';
  return enabled ? `在${place} › 设置` : `在${place}（插件没开，去插件中心打开）`;
}

/**
 * 待打开的那一项：设置页搜索点了「在记忆页 › 设置」先记下来，再开记忆页；
 * 记忆页挂上后切到设置分区，PluginSettings 滚到那一项、焦点落上去，接走后清掉。
 */
const request = createStore<{ readonly pluginId: string; readonly key: string }>(() => ({
  pluginId: '',
  key: '',
}));

export const pluginSettingRequest = request;

export function requestPluginSetting(pluginId: string, key: string): void {
  request.setState({ pluginId, key });
}

/** 接走这个插件的待办：有就回那一项的键并清掉，没有回空串。 */
export function takePluginSettingRequest(pluginId: string): string {
  const state = request.getState();
  if (state.pluginId !== pluginId || state.key === '') return '';
  request.setState({ pluginId: '', key: '' });
  return state.key;
}

/** 设置组的声明：和设置页拿到的一样。 */
export interface SettingsDeclarationLike {
  readonly id: string;
  readonly group: string;
  readonly schema: { readonly properties?: Record<string, unknown> };
  readonly description?: string;
}

/** 插件页里那份设置表单要的几样：和设置页的 SettingsForm 同一套，只用到这几项。 */
export interface PluginSettingsFormProps {
  readonly declarations: readonly SettingsDeclarationLike[];
  readonly values: Readonly<Record<string, unknown>>;
  readonly onChange?: (values: Readonly<Record<string, unknown>>) => void;
  readonly modified?: ReadonlySet<string>;
  readonly onRestoreKey?: (key: string) => void;
  readonly onRestoreGroup?: (group: string) => void;
  readonly resetToken?: number;
}

/**
 * 设置表单由设置页那份交进来（SettingsPage.tsx 装载时登记）：表单里用到外壳的全局接口，
 * 宿主直接引它会把那些文件拉进插件的类型检查。没登记时插件页的设置分区写「没有可改的设置」。
 */
let settingsForm: ComponentType<PluginSettingsFormProps> | null = null;

export function providePluginSettingsForm(form: ComponentType<PluginSettingsFormProps>): void {
  settingsForm = form;
}

export function pluginSettingsForm(): ComponentType<PluginSettingsFormProps> | null {
  return settingsForm;
}
