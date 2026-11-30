import {
  DISABLED_PLUGINS_SETTING_KEY,
  normalizeDisabledPluginIds,
  type PluginManifest,
  type SettingsView,
} from '@feng/contracts';
import { toCommandFailure } from './command-handler';
import type { PluginLoader } from './kernel/loader';

export type DisabledPluginAction = 'load' | 'unload';

export interface DisabledPluginFailure {
  readonly pluginId: string;
  readonly action: DisabledPluginAction;
  readonly reason: string;
  readonly requestId: string | null;
}

export interface DisabledPluginSyncOptions {
  readonly manifests: () => readonly PluginManifest[];
  readonly loader: Pick<PluginLoader, 'setDisabledPluginIds' | 'unload' | 'load'>;
  readonly initialDisabledPluginIds?: readonly string[];
  readonly onFailure: (failure: DisabledPluginFailure) => void;
  readonly onStateChanged: () => void;
  /** 这份同步管哪些插件；数据文件夹里的插件由它自己的管理器按「装上」和停用一起装卸，这里不碰。 */
  readonly owns?: (pluginId: string) => boolean;
}

export function createDisabledPluginSync(options: DisabledPluginSyncOptions) {
  let current = normalizeDisabledPluginIds(options.initialDisabledPluginIds ?? []);
  return async function syncDisabledPlugins(
    view: SettingsView,
    requestId: string | null = null,
  ): Promise<void> {
    const next = normalizeDisabledPluginIds(view.values[DISABLED_PLUGINS_SETTING_KEY]);
    const owns = options.owns ?? (() => true);
    const added = next.filter((id) => !current.includes(id) && owns(id));
    const removed = current.filter((id) => !next.includes(id) && owns(id));
    current = next;
    options.loader.setDisabledPluginIds(next);
    const manifests = options.manifests();
    const titleOf = (pluginId: string): string =>
      manifests.find((manifest) => manifest.id === pluginId)?.title ?? pluginId;

    for (const pluginId of added) {
      try {
        await options.loader.unload(pluginId, '停用清单变更');
        options.onStateChanged();
      } catch (error: unknown) {
        const failure = toCommandFailure(error);
        options.onFailure({
          pluginId,
          action: 'unload',
          reason: `插件「${titleOf(pluginId)}」卸载失败：${failure.message}`,
          requestId,
        });
      }
    }

    for (const pluginId of removed) {
      try {
        const loaded = await options.loader.load(manifests, pluginId);
        if (loaded === null) {
          options.onFailure({
            pluginId,
            action: 'load',
            reason: `插件「${titleOf(pluginId)}」装载失败，详见基座日志。`,
            requestId,
          });
          continue;
        }
        options.onStateChanged();
      } catch (error: unknown) {
        const failure = toCommandFailure(error);
        options.onFailure({
          pluginId,
          action: 'load',
          reason: `插件「${titleOf(pluginId)}」装载失败：${failure.message}`,
          requestId,
        });
      }
    }
  };
}
