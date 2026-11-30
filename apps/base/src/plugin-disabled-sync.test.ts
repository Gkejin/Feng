import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DISABLED_PLUGINS_SETTING_KEY, type SettingsView } from '@feng/contracts';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createKernel } from './kernel';
import { createPluginLoader, scanPluginManifests } from './kernel/loader';
import { createKernelServices } from './kernel/services';
import { createDisabledPluginSync, type DisabledPluginFailure } from './plugin-disabled-sync';

const RESOURCE_SERVER = `
export default function apply(ctx, resources) {
  resources.timer.setInterval(() => {}, 1000);
  resources.slot.inject('sidebar', () => {});
}
`;
const NOOP_SERVER = `export default function apply() {}`;

function manifestJson(overrides: Record<string, unknown> = {}): string {
  return JSON.stringify({
    name: '测试插件',
    fengApp: {
      id: 'sample-panel',
      title: '示例面板',
      server: 'server/index.mjs',
      client: 'client/index.js',
      provides: [],
      requires: [],
      slots: ['sidebar'],
      permissions: ['timer'],
      ...overrides,
    },
  });
}

function viewWith(ids: readonly string[]): SettingsView {
  return {
    values: { [DISABLED_PLUGINS_SETTING_KEY]: [...ids] },
    origins: {},
    changedDefaults: [],
    problems: [],
  };
}

let pluginsDir: string;
let pluginDataDir: string;

beforeAll(async () => {
  pluginsDir = await mkdtemp(join(tmpdir(), 'assistant-disabled-sync-'));
  pluginDataDir = await mkdtemp(join(tmpdir(), 'assistant-disabled-sync-data-'));
  for (const [id, source, overrides] of [
    ['sample-panel', RESOURCE_SERVER, {}],
    ['settings', NOOP_SERVER, { id: 'settings', title: '设置' }],
    [
      'broken-panel',
      NOOP_SERVER,
      {
        id: 'broken-panel',
        title: '坏插件',
        requires: ['missing:service'],
        slots: [],
        permissions: [],
      },
    ],
  ] as const) {
    await mkdir(join(pluginsDir, id, 'server'), { recursive: true });
    await writeFile(join(pluginsDir, id, 'package.json'), manifestJson(overrides));
    await writeFile(join(pluginsDir, id, 'server', 'index.mjs'), source);
  }
});

afterAll(async () => {
  await rm(pluginsDir, { recursive: true, force: true });
  await rm(pluginDataDir, { recursive: true, force: true });
});

describe('停用清单运行中同步', () => {
  it('加进清单立即卸载且资源归零，移出后重新装载，受保护插件不动，失败有中文原因', async () => {
    const kernel = await createKernel();
    const failures: DisabledPluginFailure[] = [];
    const loader = createPluginLoader({
      ctx: kernel.ctx,
      pluginsDir,
      pluginDataDir,
      slots: createKernelServices().slots,
      disabledPluginIds: ['broken-panel'],
    });
    const manifests = await scanPluginManifests(pluginsDir);
    try {
      await loader.loadAll(manifests);
      const sync = createDisabledPluginSync({
        manifests: () => manifests,
        loader,
        initialDisabledPluginIds: ['broken-panel'],
        onFailure: (failure) => failures.push(failure),
        onStateChanged: () => undefined,
      });

      expect(loader.loaded.map((entry) => entry.manifest.id)).toEqual(
        expect.arrayContaining(['sample-panel', 'settings']),
      );
      expect(await loader.resourceCounts('sample-panel')).toMatchObject({
        timer: 1,
        slot: 1,
        total: 2,
      });

      await sync(viewWith(['sample-panel', 'settings', 'broken-panel']));
      expect(loader.loaded.map((entry) => entry.manifest.id)).not.toContain('sample-panel');
      expect(loader.loaded.map((entry) => entry.manifest.id)).toContain('settings');
      expect(await loader.resourceCounts('sample-panel')).toBeNull();

      await sync(viewWith(['broken-panel']));
      expect(loader.loaded.map((entry) => entry.manifest.id)).toContain('sample-panel');
      expect(await loader.resourceCounts('sample-panel')).toMatchObject({
        timer: 1,
        slot: 1,
        total: 2,
      });

      await sync(viewWith(['sample-panel', 'settings', 'broken-panel']));
      expect(loader.loaded.map((entry) => entry.manifest.id)).toContain('settings');
      expect(loader.loaded.map((entry) => entry.manifest.id)).not.toContain('sample-panel');

      await sync(viewWith(['broken-panel']));
      expect(loader.loaded.map((entry) => entry.manifest.id)).toContain('sample-panel');

      await sync(viewWith([]));
      expect(failures).toHaveLength(1);
      expect(failures[0]).toMatchObject({
        pluginId: 'broken-panel',
        action: 'load',
        requestId: null,
      });
      expect(failures[0]?.reason).toContain('装载失败');
    } finally {
      await loader.unloadAll('测试清理');
      await kernel.dispose();
    }
  });
});
