import {
  DISABLED_PLUGINS_SETTING_KEY,
  type PluginManifest,
  type SettingsView,
} from '@feng/contracts';
import { describe, expect, it } from 'vitest';
import { createDisabledPluginSync } from '../../apps/base/src/plugin-disabled-sync';
import { pluginCatalog } from '../../apps/base/src/plugins-routes';
import type { PluginLoader } from '../../apps/base/src/kernel/loader';

function manifestOf(id: string): PluginManifest {
  return {
    id,
    title: `${id} 插件`,
    server: 'server/index.mjs',
    client: '',
    provides: [],
    requires: [],
    slots: [],
    permissions: [],
  };
}

function viewWith(ids: readonly string[]): SettingsView {
  return {
    values: { [DISABLED_PLUGINS_SETTING_KEY]: [...ids] },
    origins: {},
    changedDefaults: [],
    problems: [],
  };
}

describe('关掉的插件仍留在插件目录里', () => {
  it('关掉画布后目录还列着它并标成没装，开回来标成装着', async () => {
    const all = [manifestOf('canvas'), manifestOf('groups')];
    const loaded = new Map(all.map((manifest) => [manifest.id, manifest]));
    const loader = {
      setDisabledPluginIds: () => undefined,
      unload: async (pluginId: string) => {
        await Promise.resolve();
        loaded.delete(pluginId);
        return true;
      },
      load: async (_manifests: readonly PluginManifest[], pluginId: string) => {
        await Promise.resolve();
        const manifest = all.find((entry) => entry.id === pluginId);
        if (manifest === undefined) return null;
        loaded.set(pluginId, manifest);
        return { manifest, host: null, dispose: () => Promise.resolve() };
      },
    } as unknown as PluginLoader;
    const sync = createDisabledPluginSync({
      manifests: () => all,
      loader,
      onStateChanged: () => undefined,
      onFailure: () => undefined,
    });
    // 和 /plugin-catalog 一样：目录用全套清单，installed 从当前装着的清单算。
    const catalog = () => pluginCatalog(all, new Set(loaded.keys()));

    await sync(viewWith([]));
    expect(catalog().find((entry) => entry.pluginId === 'canvas')).toMatchObject({
      installed: true,
    });

    await sync(viewWith(['canvas']));
    const afterOff = catalog();
    expect(afterOff.map((entry) => entry.pluginId)).toEqual(['canvas', 'groups']);
    expect(afterOff.find((entry) => entry.pluginId === 'canvas')).toMatchObject({
      installed: false,
    });
    expect(afterOff.find((entry) => entry.pluginId === 'groups')).toMatchObject({
      installed: true,
    });

    await sync(viewWith([]));
    expect(catalog().find((entry) => entry.pluginId === 'canvas')).toMatchObject({
      installed: true,
    });
  });
});
