import {
  DISABLED_PLUGINS_SETTING_KEY,
  normalizeDisabledPluginIds,
  type PluginManifest,
  type SettingsView,
} from '@feng/contracts';
import { toCommandFailure } from './command-handler';
import { orderByDependencies, type PluginLoader } from './kernel/loader';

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
    const manifests = options.manifests();
    const titleOf = (pluginId: string): string =>
      manifests.find((manifest) => manifest.id === pluginId)?.title ?? pluginId;

    // 装载路径按停用清单跳过插件，要移出清单的那几个得先从这里放出来才装得回去。
    // 装卸成没成下面逐个核对：没成的退回旧状态，下次同步拿同一份清单还会再试一次。
    options.loader.setDisabledPluginIds(next);
    const applied = new Set<string>(next);

    for (const pluginId of added) {
      try {
        await options.loader.unload(pluginId, '停用清单变更');
        options.onStateChanged();
      } catch (error: unknown) {
        // 还在跑：不能当成已停用，留在旧状态。
        applied.delete(pluginId);
        const failure = toCommandFailure(error);
        options.onFailure({
          pluginId,
          action: 'unload',
          reason: `插件「${titleOf(pluginId)}」卸载失败：${failure.message}`,
          requestId,
        });
      }
    }

    // 一次放开多个时按依赖先后装：提供方先起来，消费者才不会因缺 requires 服务装不上。
    const loadOrder = orderByDependencies(
      manifests.filter((manifest) => removed.includes(manifest.id)),
    ).map((manifest) => manifest.id);
    for (const pluginId of [...loadOrder, ...removed.filter((id) => !loadOrder.includes(id))]) {
      try {
        const loaded = await options.loader.load(manifests, pluginId);
        if (loaded === null) {
          // 没装上：仍算停用，下次同步再试。
          applied.add(pluginId);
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
        // 没装上：仍算停用，下次同步再试。
        applied.add(pluginId);
        const failure = toCommandFailure(error);
        options.onFailure({
          pluginId,
          action: 'load',
          reason: `插件「${titleOf(pluginId)}」装载失败：${failure.message}`,
          requestId,
        });
      }
    }

    current = [...applied];
    options.loader.setDisabledPluginIds(current);
  };
}
