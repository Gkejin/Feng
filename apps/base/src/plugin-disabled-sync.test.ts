import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  DISABLED_PLUGINS_SETTING_KEY,
  type PluginManifest,
  type SettingsView,
} from '@feng/contracts';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createKernel } from './kernel';
import {
  createPluginLoader,
  scanPluginManifests,
  type LoadedPlugin,
  type PluginLoader,
} from './kernel/loader';
import { createKernelServices } from './kernel/services';
import { createDisabledPluginSync, type DisabledPluginFailure } from './plugin-disabled-sync';

const RESOURCE_SERVER = `
export default function apply(ctx, resources) {
  resources.timer.setInterval(() => {}, 1000);
  resources.slot.inject('sidebar', () => {});
}
`;
const NOOP_SERVER = `export default function apply() {}`;
const PROVIDE_SERVER = `export default function apply(ctx, resources) { resources.provide('registry', {}); }`;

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

function manifestOf(id: string, title: string = id): PluginManifest {
  return {
    id,
    title,
    server: 'server/index.mjs',
    client: 'client/index.js',
    provides: [],
    requires: [],
    slots: [],
    permissions: [],
  };
}

interface FakeLoaderState {
  readonly unloadCalls: string[];
  readonly loadCalls: string[];
  readonly disabledSnapshots: string[][];
  unloadFailuresLeft: number;
  loadFailuresLeft: number;
}

/** 装卸会失败的假装载器：前几次调用按次数抛错或返回 null，之后照常成功。 */
function fakeLoader(manifests: readonly PluginManifest[]): {
  loader: Pick<PluginLoader, 'setDisabledPluginIds' | 'unload' | 'load'>;
  state: FakeLoaderState;
} {
  const state: FakeLoaderState = {
    unloadCalls: [],
    loadCalls: [],
    disabledSnapshots: [],
    unloadFailuresLeft: 0,
    loadFailuresLeft: 0,
  };
  const loader: Pick<PluginLoader, 'setDisabledPluginIds' | 'unload' | 'load'> = {
    setDisabledPluginIds: (pluginIds) => {
      state.disabledSnapshots.push([...pluginIds]);
    },
    unload: async (pluginId) => {
      await Promise.resolve();
      state.unloadCalls.push(pluginId);
      if (state.unloadFailuresLeft > 0) {
        state.unloadFailuresLeft -= 1;
        throw new Error('插件进程没退出，端口还占着');
      }
      return true;
    },
    load: async (_all, pluginId) => {
      await Promise.resolve();
      state.loadCalls.push(pluginId);
      if (state.loadFailuresLeft > 0) {
        state.loadFailuresLeft -= 1;
        return null;
      }
      const manifest = manifests.find((candidate) => candidate.id === pluginId);
      const loaded: LoadedPlugin = {
        manifest: manifest ?? manifestOf(pluginId),
        host: null,
        dispose: () => Promise.resolve(),
      };
      return loaded;
    },
  };
  return { loader, state };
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

describe('停用清单同步失败时下次再试', () => {
  it('卸载第一次抛错不算已停用，同一份设置再同步一次才卸掉，之后不再重复卸', async () => {
    const manifests = [manifestOf('sample-panel', '示例面板')];
    const { loader, state } = fakeLoader(manifests);
    state.unloadFailuresLeft = 1;
    const failures: DisabledPluginFailure[] = [];
    const sync = createDisabledPluginSync({
      manifests: () => manifests,
      loader,
      onFailure: (failure) => failures.push(failure),
      onStateChanged: () => undefined,
    });

    await sync(viewWith(['sample-panel']));
    expect(state.unloadCalls).toEqual(['sample-panel']);
    expect(failures).toHaveLength(1);
    expect(failures[0]).toMatchObject({
      pluginId: 'sample-panel',
      action: 'unload',
      requestId: null,
    });
    expect(failures[0]?.reason).toContain('卸载失败');
    // 卸载没成，基座记下的停用清单不能写着它已经停了。
    expect(state.disabledSnapshots.slice(-1)).toEqual([[]]);

    await sync(viewWith(['sample-panel']));
    expect(state.unloadCalls).toEqual(['sample-panel', 'sample-panel']);
    expect(failures).toHaveLength(1);
    expect(state.disabledSnapshots.slice(-1)).toEqual([['sample-panel']]);

    await sync(viewWith(['sample-panel']));
    expect(state.unloadCalls).toHaveLength(2);
  });

  it('装载没装上仍算停用，下次同步再试，成功后不再重复装', async () => {
    const manifests = [manifestOf('sample-panel', '示例面板')];
    const { loader, state } = fakeLoader(manifests);
    state.loadFailuresLeft = 1;
    const failures: DisabledPluginFailure[] = [];
    const sync = createDisabledPluginSync({
      manifests: () => manifests,
      loader,
      initialDisabledPluginIds: ['sample-panel'],
      onFailure: (failure) => failures.push(failure),
      onStateChanged: () => undefined,
    });

    await sync(viewWith([]));
    expect(state.loadCalls).toEqual(['sample-panel']);
    expect(failures).toHaveLength(1);
    expect(failures[0]).toMatchObject({ pluginId: 'sample-panel', action: 'load' });
    expect(failures[0]?.reason).toContain('装载失败');
    expect(state.disabledSnapshots.slice(-1)).toEqual([['sample-panel']]);

    await sync(viewWith([]));
    expect(state.loadCalls).toHaveLength(2);
    expect(failures).toHaveLength(1);
    expect(state.disabledSnapshots.slice(-1)).toEqual([[]]);

    await sync(viewWith([]));
    expect(state.loadCalls).toHaveLength(2);
  });
});

describe('一次放开多个插件按依赖顺序装', () => {
  it('消费者排在提供方前面时两个都装得上', async () => {
    const kernel = await createKernel();
    const dir = await mkdtemp(join(tmpdir(), 'assistant-disabled-sync-order-'));
    const dataDir = await mkdtemp(join(tmpdir(), 'assistant-disabled-sync-order-data-'));
    for (const def of [
      { id: 'svc-provider', provides: ['registry'], requires: [] as string[] },
      { id: 'svc-consumer', provides: [] as string[], requires: ['svc-provider:registry'] },
    ]) {
      await mkdir(join(dir, def.id, 'server'), { recursive: true });
      await writeFile(
        join(dir, def.id, 'package.json'),
        manifestJson({
          id: def.id,
          title: def.id,
          provides: def.provides,
          requires: def.requires,
          slots: [],
          permissions: [],
        }),
      );
      await writeFile(
        join(dir, def.id, 'server', 'index.mjs'),
        def.provides.length > 0 ? PROVIDE_SERVER : NOOP_SERVER,
      );
    }
    const loader = createPluginLoader({
      ctx: kernel.ctx,
      pluginsDir: dir,
      pluginDataDir: dataDir,
      slots: createKernelServices().slots,
      // 清单顺序里先列消费者。
      disabledPluginIds: ['svc-consumer', 'svc-provider'],
    });
    const manifests = await scanPluginManifests(dir);
    try {
      await loader.loadAll(manifests);
      expect(loader.loaded).toHaveLength(0);
      const failures: DisabledPluginFailure[] = [];
      const sync = createDisabledPluginSync({
        manifests: () => manifests,
        loader,
        initialDisabledPluginIds: ['svc-consumer', 'svc-provider'],
        onFailure: (failure) => failures.push(failure),
        onStateChanged: () => undefined,
      });
      await sync(viewWith([]));
      expect(loader.loaded.map((entry) => entry.manifest.id).sort()).toEqual([
        'svc-consumer',
        'svc-provider',
      ]);
      expect(failures).toHaveLength(0);
    } finally {
      await loader.unloadAll('测试清理');
      await kernel.dispose();
      await rm(dir, { recursive: true, force: true });
      await rm(dataDir, { recursive: true, force: true });
    }
  });
});
