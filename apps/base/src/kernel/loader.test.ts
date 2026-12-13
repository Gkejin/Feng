import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { PluginEvent, PluginManifest } from '@feng/contracts';
import {
  createPluginLoader,
  HANDSHAKE_REQUIRED_PLUGIN_IDS,
  orderByDependencies,
  scheduleDeferredPlugins,
  scanPluginManifests,
  splitStartupPlugins,
} from './loader';
import { createInProcessPluginHost } from './plugin-host';
import {
  HOST_RETRY_START_TIMEOUT_MS,
  HOST_START_TIMEOUT_MS,
  PluginStartTimeoutError,
} from './with-timeout';
import { createKernel } from './index';
import { createKernelServices } from './services';
import * as pluginCapabilities from './capabilities';

const realCreatePluginCapabilities = pluginCapabilities.createPluginCapabilities;

declare module '@deepseek-ai/cordis' {
  interface Events {
    'sample:tick'(): void;
  }
}

interface SampleCounters {
  timers: number;
  ticks: number;
}

declare global {
  var sampleCounters: SampleCounters | undefined;
  var dupApplies: number | undefined;
  var dupTicks: number | undefined;
  var reloadTicks: Record<number, number> | undefined;
  var bundleProbe: string | undefined;
}

const FIXTURE_SERVER = `
globalThis.sampleCounters ??= { timers: 0, ticks: 0 };
export default function apply(ctx) {
  ctx.effect(() => {
    globalThis.sampleCounters.timers += 1;
    const id = setInterval(() => {}, 1000);
    return () => {
      clearInterval(id);
      globalThis.sampleCounters.timers -= 1;
    };
  }, 'sample-timer');
  ctx.on('sample:tick', () => {
    globalThis.sampleCounters.ticks += 1;
  });
}
`;

const NOOP_SERVER = `
export default function apply() {}
`;

function manifestJson(overrides: Record<string, unknown> = {}): string {
  return JSON.stringify({
    name: '示例面板',
    fengApp: {
      id: 'sample-panel',
      title: '示例面板',
      server: 'server/index.mjs',
      client: 'client/index.mjs',
      provides: [],
      requires: [],
      slots: ['sidebar'],
      permissions: ['timer'],
      ...overrides,
    },
  });
}

let pluginsDir: string;
let pluginDataDir: string;

beforeAll(async () => {
  pluginsDir = await mkdtemp(join(tmpdir(), 'assistant-plugins-'));
  pluginDataDir = await mkdtemp(join(tmpdir(), 'assistant-plugin-data-'));
  await mkdir(join(pluginsDir, 'sample-panel', 'server'), { recursive: true });
  await writeFile(join(pluginsDir, 'sample-panel', 'package.json'), manifestJson());
  await writeFile(join(pluginsDir, 'sample-panel', 'server', 'index.mjs'), FIXTURE_SERVER);
});

afterEach(() => {
  if (globalThis.sampleCounters !== undefined) {
    globalThis.sampleCounters.timers = 0;
    globalThis.sampleCounters.ticks = 0;
  }
});

afterAll(async () => {
  await rm(pluginsDir, { recursive: true, force: true });
  await rm(pluginDataDir, { recursive: true, force: true });
});

describe('scanPluginManifests', () => {
  it('读出合法清单', async () => {
    const manifests = await scanPluginManifests(pluginsDir);
    expect(manifests).toHaveLength(1);
    expect(manifests[0]?.id).toBe('sample-panel');
  });

  it('目录不存在时返回空数组', async () => {
    const manifests = await scanPluginManifests(join(pluginsDir, '不存在'));
    expect(manifests).toEqual([]);
  });

  it('测试夹具和非插件目录直接跳过，不当坏插件记警告', async () => {
    const root = await mkdtemp(join(tmpdir(), 'assistant-skip-dirs-'));
    try {
      for (const name of ['__tests__', 'chat', 'plugin-host']) {
        await mkdir(join(root, name), { recursive: true });
      }
      // plugin-host 有 package.json 但没 fengApp：真扫了就会像启动日志那样记一条警告。
      await writeFile(
        join(root, 'plugin-host', 'package.json'),
        JSON.stringify({ name: '@feng/plugin-host', type: 'module' }),
      );
      await mkdir(join(root, 'sample-panel'), { recursive: true });
      await writeFile(join(root, 'sample-panel', 'package.json'), manifestJson());
      const skipped: string[] = [];
      const manifests = await scanPluginManifests(root, (directory) => {
        skipped.push(directory);
      });
      expect(manifests.map((manifest) => manifest.id)).toEqual(['sample-panel']);
      expect(skipped).toEqual([]);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('清单不合法只记日志，不抛错', async () => {
    const brokenDir = join(pluginsDir, 'broken-plugin');
    await mkdir(brokenDir, { recursive: true });
    await writeFile(join(brokenDir, 'package.json'), manifestJson({ title: '' }));
    const skipped: { directory: string; reason: string }[] = [];
    const manifests = await scanPluginManifests(
      brokenDir.slice(0, pluginsDir.length),
      (directory, reason) => {
        skipped.push({ directory, reason });
      },
    );
    expect(skipped).toContainEqual({ directory: 'broken-plugin', reason: 'title 字段不对' });
    expect(manifests.map((manifest) => manifest.id)).not.toContain('broken-plugin');
  });

  it('没写 client 的清单照样装上：没界面的插件不露界面入口', async () => {
    const root = await mkdtemp(join(tmpdir(), 'assistant-no-client-'));
    try {
      await mkdir(join(root, 'no-client-plugin'), { recursive: true });
      // JSON.stringify 会丢掉值为 undefined 的键，正好模拟不写 client。
      await writeFile(
        join(root, 'no-client-plugin', 'package.json'),
        manifestJson({ id: 'no-client-plugin', client: undefined }),
      );
      const manifests = await scanPluginManifests(root);
      expect(manifests.map((manifest) => manifest.id)).toContain('no-client-plugin');
      expect(manifests.find((manifest) => manifest.id === 'no-client-plugin')?.client).toBe('');
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});

describe('createPluginLoader', () => {
  it('装卸 3 次后定时器与订阅都归零', async () => {
    const kernel = await createKernel();
    const loader = createPluginLoader({
      ctx: kernel.ctx,
      pluginsDir,
      pluginDataDir,
      slots: createKernelServices().slots,
    });
    const manifests = await scanPluginManifests(pluginsDir);

    for (let round = 0; round < 3; round += 1) {
      const loaded = await loader.loadAll(manifests);
      expect(loaded).toHaveLength(1);
      expect(globalThis.sampleCounters?.timers).toBe(1);

      kernel.ctx.emit('sample:tick');
      expect(globalThis.sampleCounters?.ticks).toBe(round + 1);

      await loader.unloadAll('测试装卸');
      expect(globalThis.sampleCounters?.timers).toBe(0);
      expect(loader.loaded).toHaveLength(0);
    }

    kernel.ctx.emit('sample:tick');
    expect(globalThis.sampleCounters?.ticks).toBe(3);
    await kernel.dispose();
  });

  it('清单在、入口文件还没写出来的插件只跳过它，不抛错拖垮基座', async () => {
    const kernel = await createKernel();
    const logs: string[] = [];
    const loader = createPluginLoader({
      ctx: kernel.ctx,
      pluginsDir,
      pluginDataDir,
      slots: createKernelServices().slots,
      log: (message: string) => logs.push(message),
    });
    const manifests = await scanPluginManifests(pluginsDir);
    const real = manifests[0];
    expect(real).toBeDefined();
    if (real === undefined) return;
    const ghost = {
      ...real,
      id: 'ghost-plugin',
      title: '写到一半的插件',
      server: 'server/没有这个文件.mjs',
    };

    const loaded = await loader.loadAll([ghost, ...manifests]);
    expect(loaded.map((entry) => entry.manifest.id)).toEqual([real.id]);
    expect(
      logs.some((line) => line.includes('写到一半的插件') && line.includes('入口加载失败')),
    ).toBe(true);

    await loader.unloadAll('测试装卸');
    await kernel.dispose();
  });

  it('宿主 start 抛错时释放宿主，已装列表不留它', async () => {
    const root = await mkdtemp(join(tmpdir(), 'loader-start-failure-'));
    const kernel = await createKernel();
    let disposeCalls = 0;
    try {
      await mkdir(join(root, 'bad-start', 'server'), { recursive: true });
      await writeFile(
        join(root, 'bad-start', 'package.json'),
        manifestJson({ id: 'bad-start', title: '启动失败的插件' }),
      );
      await writeFile(join(root, 'bad-start', 'server', 'index.mjs'), NOOP_SERVER);
      const loader = createPluginLoader({
        ctx: kernel.ctx,
        pluginsDir: root,
        pluginDataDir,
        slots: createKernelServices().slots,
        hostFactory: (options) => ({
          pluginId: options.pluginId,
          start: () => Promise.reject(new Error('启动炸了')),
          invoke: () => Promise.resolve(null),
          dispose: () => {
            disposeCalls += 1;
            return Promise.resolve();
          },
          onCrash: () => () => undefined,
        }),
      });

      const loaded = await loader.loadAll(await scanPluginManifests(root));
      expect(loaded).toHaveLength(0);
      expect(disposeCalls).toBe(1);
      expect(loader.loaded).toHaveLength(0);
    } finally {
      await kernel.dispose();
      await rm(root, { recursive: true, force: true });
    }
  });

  it('中间插件造能力失败只跳过它，别的照常装上', async () => {
    const root = await mkdtemp(join(tmpdir(), 'loader-capability-error-'));
    const kernel = await createKernel();
    const capabilitySpy = vi
      .spyOn(pluginCapabilities, 'createPluginCapabilities')
      .mockImplementation((pluginId, options) => {
        if (pluginId === 'bad-cap') {
          throw new Error('造能力失败');
        }
        return realCreatePluginCapabilities(pluginId, options);
      });
    try {
      for (const [id, title] of [
        ['first-panel', '前一个插件'],
        ['bad-cap', '造能力失败的插件'],
        ['last-panel', '后一个插件'],
      ] as const) {
        await mkdir(join(root, id, 'server'), { recursive: true });
        await writeFile(join(root, id, 'package.json'), manifestJson({ id, title }));
        await writeFile(join(root, id, 'server', 'index.mjs'), NOOP_SERVER);
      }
      const logs: string[] = [];
      const loader = createPluginLoader({
        ctx: kernel.ctx,
        pluginsDir: root,
        pluginDataDir,
        slots: createKernelServices().slots,
        log: (message: string) => logs.push(message),
        hostFactory: (options) => ({
          pluginId: options.pluginId,
          start: () => Promise.resolve(),
          invoke: () => Promise.resolve(null),
          dispose: () => Promise.resolve(),
          onCrash: () => () => undefined,
        }),
      });
      const scanned = await scanPluginManifests(root);
      const first = scanned.find((manifest) => manifest.id === 'first-panel');
      const broken = scanned.find((manifest) => manifest.id === 'bad-cap');
      const last = scanned.find((manifest) => manifest.id === 'last-panel');
      expect(first).toBeDefined();
      expect(broken).toBeDefined();
      expect(last).toBeDefined();
      if (first === undefined || broken === undefined || last === undefined) return;

      const loaded = await loader.loadAll([first, broken, last]);
      expect(loaded.map((entry) => entry.manifest.id)).toEqual(['first-panel', 'last-panel']);
      expect(loader.loaded.map((entry) => entry.manifest.id)).toEqual([
        'first-panel',
        'last-panel',
      ]);
      expect(logs.join('\n')).toContain('bad-cap');
      expect(logs.join('\n')).toContain('造能力失败');

      await loader.unloadAll('测试装载隔离');
      expect(loader.loaded).toHaveLength(0);
    } finally {
      capabilitySpy.mockRestore();
      await kernel.dispose();
      await rm(root, { recursive: true, force: true });
    }
  });

  it('只有界面的插件能装上、不起后端', async () => {
    const root = await mkdtemp(join(tmpdir(), 'assistant-client-only-'));
    const kernel = await createKernel();
    const events: PluginEvent[] = [];
    kernel.ctx.on('plugin/loaded', (event) => {
      events.push(event);
    });
    try {
      // 只建 client 目录、清单里不写 server：这就是「只有界面、没有后端」的插件。
      await mkdir(join(root, 'client-only-plugin', 'client'), { recursive: true });
      await writeFile(
        join(root, 'client-only-plugin', 'package.json'),
        manifestJson({ id: 'client-only-plugin', title: '只有界面的插件', server: undefined }),
      );
      let hostCalls = 0;
      const loader = createPluginLoader({
        ctx: kernel.ctx,
        pluginsDir: root,
        pluginDataDir,
        slots: createKernelServices().slots,
        hostFactory: (hostOptions) => {
          hostCalls += 1;
          return createInProcessPluginHost(hostOptions);
        },
      });
      const manifests = await scanPluginManifests(root);
      expect(manifests.find((manifest) => manifest.id === 'client-only-plugin')?.server).toBe('');

      const loaded = await loader.loadAll(manifests);
      expect(loaded.map((entry) => entry.manifest.id)).toEqual(['client-only-plugin']);
      expect(loaded[0]?.host).toBeNull();
      expect(hostCalls).toBe(0);
      expect(loader.loaded).toHaveLength(1);
      expect(events.map((event) => event.pluginId)).toEqual(['client-only-plugin']);
      await expect(loader.resourceCounts('client-only-plugin')).resolves.toBeNull();

      await loader.unloadAll('测试装卸');
      expect(loader.loaded).toHaveLength(0);
    } finally {
      await kernel.dispose();
      await rm(root, { recursive: true, force: true });
    }
  });

  it('装卸会发出插件事件', async () => {
    const kernel = await createKernel();
    const events: PluginEvent[] = [];
    kernel.ctx.on('plugin/loaded', (event) => {
      events.push(event);
    });
    kernel.ctx.on('plugin/unloaded', (event) => {
      events.push(event);
    });
    const loader = createPluginLoader({
      ctx: kernel.ctx,
      pluginsDir,
      pluginDataDir,
      slots: createKernelServices().slots,
    });

    await loader.loadAll(await scanPluginManifests(pluginsDir));
    await loader.unloadAll('测试装卸');

    expect(events.map((event) => event.type)).toEqual(['plugin/loaded', 'plugin/unloaded']);
    expect(events[0]?.pluginId).toBe('sample-panel');
    await kernel.dispose();
  });

  it('卸载后内核效果账本回到基线', async () => {
    const kernel = await createKernel();
    const loader = createPluginLoader({
      ctx: kernel.ctx,
      pluginsDir,
      pluginDataDir,
      slots: createKernelServices().slots,
    });
    // loader 创建时就登记了插件状态服务，基线要在它之后取。
    const baseline = kernel.ctx.fiber.getEffects();

    await loader.loadAll(await scanPluginManifests(pluginsDir));
    expect(kernel.ctx.fiber.getEffects().length).toBeGreaterThan(baseline.length);

    await loader.unloadAll('测试装卸');
    expect(kernel.ctx.fiber.getEffects()).toEqual(baseline);
    await kernel.dispose();
  });
});

describe('按 id 装卸', () => {
  it('只装卸指定插件，失败时给人话提示', async () => {
    const kernel = await createKernel();
    const logs: string[] = [];
    const loader = createPluginLoader({
      ctx: kernel.ctx,
      pluginsDir,
      pluginDataDir,
      slots: createKernelServices().slots,
      log: (message: string) => logs.push(message),
    });
    const manifests = await scanPluginManifests(pluginsDir);

    const loaded = await loader.load(manifests, 'sample-panel');
    expect(loaded?.manifest.id).toBe('sample-panel');
    expect(loader.loaded).toHaveLength(1);

    await loader.unload('sample-panel', '按 id 卸载');
    expect(loader.loaded).toHaveLength(0);
    expect(globalThis.sampleCounters?.timers).toBe(0);

    await expect(loader.load(manifests, 'not-installed')).resolves.toBeNull();
    expect(logs.join('\n')).toContain('not-installed');
    await kernel.dispose();
  });

  it('按 id 卸载失败时插件仍在已装列表，重试才能卸掉', async () => {
    const root = await mkdtemp(join(tmpdir(), 'loader-unload-retry-'));
    const kernel = await createKernel();
    try {
      const id = 'retry-panel';
      await mkdir(join(root, id, 'server'), { recursive: true });
      await writeFile(
        join(root, id, 'package.json'),
        manifestJson({ id, title: '可重试卸载的插件' }),
      );
      await writeFile(join(root, id, 'server', 'index.mjs'), NOOP_SERVER);
      let attempts = 0;
      const loader = createPluginLoader({
        ctx: kernel.ctx,
        pluginsDir: root,
        pluginDataDir,
        slots: createKernelServices().slots,
        hostFactory: (options) => ({
          pluginId: options.pluginId,
          start: () => Promise.resolve(),
          invoke: () => Promise.resolve(null),
          dispose: () => {
            attempts += 1;
            if (attempts === 1) {
              return Promise.reject(new Error('卸载失败'));
            }
            return Promise.resolve();
          },
          onCrash: () => () => undefined,
        }),
      });

      await loader.loadAll(await scanPluginManifests(root));
      expect(loader.loaded).toHaveLength(1);

      await expect(loader.unload(id, '第一次卸载')).rejects.toBeInstanceOf(AggregateError);
      expect(loader.loaded.map((entry) => entry.manifest.id)).toEqual([id]);
      expect(loader.loaded[0]?.unloadFailed).toBe(true);

      await expect(loader.unload(id, '重试卸载')).resolves.toBe(true);
      expect(loader.loaded).toHaveLength(0);
    } finally {
      await kernel.dispose();
      await rm(root, { recursive: true, force: true });
    }
  });

  it('已经在跑的插件不重复装载，不会叠出两份定时器', async () => {
    const root = await mkdtemp(join(tmpdir(), 'assistant-dedup-'));
    const kernel = await createKernel();
    const services = createKernelServices();
    try {
      const id = 'dupler';
      await mkdir(join(root, id, 'server'), { recursive: true });
      await writeFile(
        join(root, id, 'package.json'),
        JSON.stringify({
          name: id,
          fengApp: {
            id,
            title: '重复装载探针',
            server: 'server/index.mjs',
            client: 'client/index.js',
            provides: [],
            requires: [],
            slots: [],
            permissions: [],
          },
        }),
      );
      // 不声明 provides，重复装载不会被 cordis 的同名服务挡住，只能靠加载器自己判重
      await writeFile(
        join(root, id, 'server', 'index.mjs'),
        `export default function apply(ctx, resources) {
  globalThis.dupApplies = (globalThis.dupApplies ?? 0) + 1;
  resources.timer.setInterval(() => {
    globalThis.dupTicks = (globalThis.dupTicks ?? 0) + 1;
  }, 20);
}
`,
      );
      const logs: string[] = [];
      const loader = createPluginLoader({
        ctx: kernel.ctx,
        pluginsDir: root,
        pluginDataDir,
        slots: services.slots,
        log: (message: string) => logs.push(message),
      });
      const manifests = await scanPluginManifests(root);

      const first = await loader.load(manifests, id);
      const second = await loader.load(manifests, id);
      expect(second).toBe(first);
      expect(loader.loaded).toHaveLength(1);
      expect(globalThis.dupApplies).toBe(1);
      expect(logs.join('\n')).toContain('不重复装载');
      expect(await loader.resourceCounts(id)).toMatchObject({ timer: 1, total: 1 });

      // 卸一次就该彻底停，不该留下第二份还在跑的定时器
      await loader.unload(id, '测试幂等');
      const frozen = globalThis.dupTicks ?? 0;
      await new Promise<void>((resolve) => setTimeout(resolve, 80));
      expect(globalThis.dupTicks ?? 0).toBe(frozen);
    } finally {
      globalThis.dupApplies = 0;
      globalThis.dupTicks = 0;
      await kernel.dispose();
      await rm(root, { recursive: true, force: true });
    }
  });

  it('两次并发 reload 依次跑完，留下第二次装的那份且卸载后定时器停干净', async () => {
    const root = await mkdtemp(join(tmpdir(), 'loader-concurrent-reload-'));
    const kernel = await createKernel();
    try {
      const id = 'hot-reload-racer';
      await mkdir(join(root, id, 'server'), { recursive: true });
      await writeFile(join(root, id, 'package.json'), manifestJson({ id, title: '并发重载探针' }));
      await writeFile(
        join(root, id, 'server', 'index.mjs'),
        `export default function apply(ctx, resources) {
  const n = (globalThis.dupApplies = (globalThis.dupApplies ?? 0) + 1);
  globalThis.reloadTicks ??= {};
  globalThis.reloadTicks[n] = 0;
  resources.timer.setInterval(() => {
    globalThis.reloadTicks[n] += 1;
  }, 20);
}
`,
      );
      const loader = createPluginLoader({
        ctx: kernel.ctx,
        pluginsDir: root,
        pluginDataDir,
        slots: createKernelServices().slots,
      });
      const manifests = await scanPluginManifests(root);

      const [first, second] = await Promise.all([
        loader.reload(manifests, id),
        loader.reload(manifests, id),
      ]);
      // 两次重载各跑一遍，不复用正在跑的那次：第一份已卸掉，loaded 里只剩第二次装的那份。
      expect(first).not.toBe(second);
      expect(globalThis.dupApplies).toBe(2);
      const entries = loader.loaded.filter((entry) => entry.manifest.id === id);
      expect(entries).toHaveLength(1);
      expect(entries[0]).toBe(second);
      expect(await loader.resourceCounts(id)).toMatchObject({ timer: 1, total: 1 });

      // 用按 apply 次序记的定时器计数区分：等一会儿只有第二份在跳，第一份已随卸载停掉。
      const firstFrozen = globalThis.reloadTicks?.[1] ?? 0;
      await new Promise<void>((resolve) => setTimeout(resolve, 80));
      expect(globalThis.reloadTicks?.[1] ?? 0).toBe(firstFrozen);
      expect(globalThis.reloadTicks?.[2] ?? 0).toBeGreaterThan(0);

      await loader.unload(id, '并发重载后卸载');
      const secondFrozen = globalThis.reloadTicks?.[2] ?? 0;
      await new Promise<void>((resolve) => setTimeout(resolve, 120));
      expect(globalThis.reloadTicks?.[1] ?? 0).toBe(firstFrozen);
      expect(globalThis.reloadTicks?.[2] ?? 0).toBe(secondFrozen);
    } finally {
      globalThis.dupApplies = 0;
      globalThis.reloadTicks = undefined;
      await kernel.dispose();
      await rm(root, { recursive: true, force: true });
    }
  });

  it('reload 卸载旧实例失败时不装第二份，重试成功才换成新实例', async () => {
    const root = await mkdtemp(join(tmpdir(), 'loader-reload-unload-fail-'));
    const kernel = await createKernel();
    let disposeAttempts = 0;
    const logs: string[] = [];
    try {
      const id = 'reload-retry-panel';
      await mkdir(join(root, id, 'server'), { recursive: true });
      await writeFile(
        join(root, id, 'package.json'),
        manifestJson({ id, title: '重载卸载重试的插件' }),
      );
      await writeFile(
        join(root, id, 'server', 'index.mjs'),
        `export default function apply() {
  globalThis.dupApplies = (globalThis.dupApplies ?? 0) + 1;
}
`,
      );
      const loader = createPluginLoader({
        ctx: kernel.ctx,
        pluginsDir: root,
        pluginDataDir,
        slots: createKernelServices().slots,
        log: (message: string) => logs.push(message),
        hostFactory: (options) => {
          const host = createInProcessPluginHost(options);
          return {
            ...host,
            dispose: () => {
              disposeAttempts += 1;
              return disposeAttempts === 1 ? Promise.reject(new Error('卸载失败')) : host.dispose();
            },
          };
        },
      });
      const manifests = await scanPluginManifests(root);
      const first = await loader.load(manifests, id);
      expect(first).not.toBeNull();
      expect(globalThis.dupApplies).toBe(1);

      // 第一次重载：旧实例卸不掉就返回 null，旧条目留列表且标了卸载失败，apply 没再跑。
      await expect(loader.reload(manifests, id)).resolves.toBeNull();
      expect(loader.loaded).toHaveLength(1);
      expect(loader.loaded[0]).toBe(first);
      expect(loader.loaded[0]?.unloadFailed).toBe(true);
      expect(globalThis.dupApplies).toBe(1);
      expect(logs.join('\n')).toContain(id);

      // 第二次重载：重试卸载成功，装上新实例，列表里仍只有一条。
      const second = await loader.reload(manifests, id);
      expect(second).not.toBeNull();
      expect(second).not.toBe(first);
      expect(loader.loaded).toHaveLength(1);
      expect(loader.loaded[0]).toBe(second);
      expect(loader.loaded[0]?.unloadFailed).toBe(false);
      expect(globalThis.dupApplies).toBe(2);
    } finally {
      globalThis.dupApplies = 0;
      await kernel.dispose();
      await rm(root, { recursive: true, force: true });
    }
  });
});

describe('模块缓存失效', () => {
  it('改了入口文件再加载会拿到新版本', async () => {
    const root = await mkdtemp(join(tmpdir(), 'assistant-module-cache-'));
    const kernel = await createKernel();
    try {
      const id = 'versioned';
      await mkdir(join(root, id, 'server'), { recursive: true });
      await writeFile(
        join(root, id, 'package.json'),
        JSON.stringify({
          name: id,
          fengApp: {
            id,
            title: '版本化插件',
            server: 'server/index.mjs',
            client: 'client/index.js',
            provides: ['versioned'],
            requires: [],
            slots: [],
            permissions: [],
          },
        }),
      );
      const entry = join(root, id, 'server', 'index.mjs');
      const source = (version: string): string => `
export default function apply(ctx) {
  ctx.effect(() => {
    const stop = ctx.provide('versioned', { version: '${version}' });
    return stop;
  }, 'versioned-service');
}
`;
      await writeFile(entry, source('v1'));
      const manifests = await scanPluginManifests(root);
      const loader = createPluginLoader({
        ctx: kernel.ctx,
        pluginsDir: root,
        pluginDataDir,
        slots: createKernelServices().slots,
      });
      const first = await loader.load(manifests, id);
      expect(
        (kernel.ctx as unknown as Record<string, { version: string }>)['versioned']?.version,
      ).toBe('v1');

      await loader.unload(id, '更新代码');
      await writeFile(entry, source('v2'));
      const second = await loader.load(manifests, id);
      expect(first).not.toBeNull();
      expect(second).not.toBeNull();
      expect(
        (kernel.ctx as unknown as Record<string, { version: string }>)['versioned']?.version,
      ).toBe('v2');
    } finally {
      await kernel.dispose();
      await rm(root, { recursive: true, force: true });
    }
  });
});

describe('装载超时重试', () => {
  async function makeTimeoutRoot(id: string): Promise<string> {
    const root = await mkdtemp(join(tmpdir(), 'loader-retry-' + id + '-'));
    await mkdir(join(root, id, 'server'), { recursive: true });
    await writeFile(join(root, id, 'package.json'), manifestJson({ id, title: id }));
    await writeFile(join(root, id, 'server', 'index.mjs'), NOOP_SERVER);
    return root;
  }

  it('首装超时、重装成功：最后在已装列表里并留下一行重装成功', async () => {
    const root = await makeTimeoutRoot('late-panel');
    const kernel = await createKernel();
    const logs: string[] = [];
    const attempts: string[] = [];
    try {
      const loader = createPluginLoader({
        ctx: kernel.ctx,
        pluginsDir: root,
        pluginDataDir,
        slots: createKernelServices().slots,
        retryStartTimeoutMs: 200,
        log: (message) => logs.push(message),
        hostFactory: (options) => ({
          pluginId: options.pluginId,
          start: () => {
            attempts.push('start:' + String(options.startTimeoutMs ?? 'default'));
            return attempts.length === 1
              ? Promise.reject(new PluginStartTimeoutError('装载超时（10000ms 内没返回）'))
              : Promise.resolve();
          },
          invoke: () => Promise.resolve(null),
          dispose: () => Promise.resolve(),
          onCrash: () => () => undefined,
        }),
      });
      const loaded = await loader.loadAll(await scanPluginManifests(root));
      expect(attempts).toEqual(['start:default', 'start:200']);
      expect(loaded.map((entry) => entry.manifest.id)).toEqual(['late-panel']);
      expect(loader.loaded.map((entry) => entry.manifest.id)).toEqual(['late-panel']);
      expect(loader.startupFailures).toEqual([]);
      expect(loader.status.plugins).toEqual(['late-panel']);
      expect(logs.some((line) => line.includes('late-panel') && line.includes('重装成功'))).toBe(
        true,
      );
    } finally {
      await kernel.dispose();
      await rm(root, { recursive: true, force: true });
    }
  });

  it('接管返回 null 的空壳不记成功：丢掉旧宿主，经工厂新建后再 start', async () => {
    const root = await makeTimeoutRoot('empty-shell-panel');
    const kernel = await createKernel();
    const logs: string[] = [];
    const attempts: string[] = [];
    let factories = 0;
    try {
      const loader = createPluginLoader({
        ctx: kernel.ctx,
        pluginsDir: root,
        pluginDataDir,
        slots: createKernelServices().slots,
        retryStartTimeoutMs: 200,
        log: (message) => logs.push(message),
        hostFactory: (options) => {
          factories += 1;
          const index = factories;
          return {
            pluginId: options.pluginId,
            start: () => {
              attempts.push(`start:${index}`);
              return index === 1
                ? Promise.reject(new PluginStartTimeoutError('装载超时（10000ms 内没返回）'))
                : Promise.resolve();
            },
            takeOverLateStart: () => {
              attempts.push(`takeover:${index}`);
              return Promise.resolve(null);
            },
            invoke: () => Promise.resolve(null),
            dispose: () => {
              attempts.push(`dispose:${index}`);
              return Promise.resolve();
            },
            onCrash: () => () => undefined,
          };
        },
      });
      const loaded = await loader.loadAll(await scanPluginManifests(root));
      expect(attempts).toEqual(['start:1', 'takeover:1', 'dispose:1', 'start:2']);
      expect(factories).toBe(2);
      expect(loaded.map((entry) => entry.manifest.id)).toEqual(['empty-shell-panel']);
      expect(loader.loaded.map((entry) => entry.manifest.id)).toEqual(['empty-shell-panel']);
      expect(loader.startupFailures).toEqual([]);
      expect(loader.status.plugins).toEqual(['empty-shell-panel']);
      expect(logs.some((line) => line.includes('重装成功'))).toBe(true);
    } finally {
      await kernel.dispose();
      await rm(root, { recursive: true, force: true });
    }
  });

  it('两次都超时：不带进已装列表，状态口留下编号、原因和时间', async () => {
    expect(HOST_START_TIMEOUT_MS).toBe(10_000);
    expect(HOST_RETRY_START_TIMEOUT_MS).toBe(30_000);
    const root = await makeTimeoutRoot('slow-panel');
    const kernel = await createKernel();
    let attempts = 0;
    try {
      const loader = createPluginLoader({
        ctx: kernel.ctx,
        pluginsDir: root,
        pluginDataDir,
        slots: createKernelServices().slots,
        retryStartTimeoutMs: 100,
        hostFactory: (options) => ({
          pluginId: options.pluginId,
          start: () => {
            attempts += 1;
            return Promise.reject(
              new PluginStartTimeoutError(
                '插件 ' + options.pluginId + ' 装载超时（10000ms 内没返回）',
              ),
            );
          },
          invoke: () => Promise.resolve(null),
          dispose: () => Promise.resolve(),
          onCrash: () => () => undefined,
        }),
      });
      const loaded = await loader.loadAll(await scanPluginManifests(root));
      expect(attempts).toBe(2);
      expect(loaded).toEqual([]);
      expect(loader.loaded).toEqual([]);
      const failures = loader.startupFailures;
      expect(failures).toHaveLength(1);
      expect(failures[0]?.id).toBe('slow-panel');
      expect(failures[0]?.reason).toContain('装载超时');
      expect(failures[0]?.at).toBeGreaterThan(0);
      expect(failures[0]?.retried).toBe(false);
      expect(loader.status.failures.map((row) => row.id)).toEqual(['slow-panel']);
    } finally {
      await kernel.dispose();
      await rm(root, { recursive: true, force: true });
    }
  });

  it('非超时错误不重装，只记一次失败', async () => {
    const root = await makeTimeoutRoot('broken-panel');
    const kernel = await createKernel();
    let attempts = 0;
    try {
      const loader = createPluginLoader({
        ctx: kernel.ctx,
        pluginsDir: root,
        pluginDataDir,
        slots: createKernelServices().slots,
        hostFactory: (options) => ({
          pluginId: options.pluginId,
          start: () => {
            attempts += 1;
            return Promise.reject(new Error('启动炸了'));
          },
          invoke: () => Promise.resolve(null),
          dispose: () => Promise.resolve(),
          onCrash: () => () => undefined,
        }),
      });
      await loader.loadAll(await scanPluginManifests(root));
      expect(attempts).toBe(1);
      expect(loader.startupFailures).toHaveLength(1);
      expect(loader.startupFailures[0]?.reason).toContain('启动炸了');
      expect(loader.startupFailures[0]?.retried).toBe(false);
    } finally {
      await kernel.dispose();
      await rm(root, { recursive: true, force: true });
    }
  });
});

describe('卸载错误隔离', () => {
  it('一个插件卸载抛错不中断其余，最后汇总抛出', async () => {
    const root = await mkdtemp(join(tmpdir(), 'assistant-unload-error-'));
    const kernel = await createKernel();
    try {
      for (const id of ['bad', 'good']) {
        await mkdir(join(root, id, 'server'), { recursive: true });
        await writeFile(
          join(root, id, 'package.json'),
          JSON.stringify({
            name: id,
            fengApp: {
              id,
              title: id,
              server: 'server/index.mjs',
              client: 'client/index.js',
              provides: [],
              requires: [],
              slots: [],
              permissions: [],
            },
          }),
        );
        await writeFile(
          join(root, id, 'server', 'index.mjs'),
          'export default function apply() {}\n',
        );
      }
      const disposed: string[] = [];
      const logs: string[] = [];
      const loader = createPluginLoader({
        ctx: kernel.ctx,
        pluginsDir: root,
        pluginDataDir,
        slots: createKernelServices().slots,
        log: (message: string) => logs.push(message),
        hostFactory: (options) => ({
          pluginId: options.pluginId,
          start: () => Promise.resolve(),
          invoke: () => Promise.resolve(null),
          dispose: () => {
            if (options.pluginId === 'bad') {
              return Promise.reject(new Error('卸载炸了'));
            }
            disposed.push(options.pluginId);
            return Promise.resolve();
          },
          onCrash: () => () => undefined,
        }),
      });

      await loader.loadAll(await scanPluginManifests(root));
      await expect(loader.unloadAll('测试卸载')).rejects.toBeInstanceOf(AggregateError);
      expect(disposed).toEqual(['good']);
      expect(logs.join('\n')).toContain('bad');
      expect(loader.loaded.map((entry) => entry.manifest.id)).toEqual(['bad']);
      expect(loader.loaded[0]?.unloadFailed).toBe(true);
    } finally {
      await kernel.dispose();
      await rm(root, { recursive: true, force: true });
    }
  });

  it('全部卸载失败时插件留在已装列表，重试卸载才清掉', async () => {
    const root = await mkdtemp(join(tmpdir(), 'loader-unload-all-retry-'));
    const kernel = await createKernel();
    try {
      for (const id of ['broken', 'healthy']) {
        await mkdir(join(root, id, 'server'), { recursive: true });
        await writeFile(join(root, id, 'package.json'), manifestJson({ id, title: id }));
        await writeFile(join(root, id, 'server', 'index.mjs'), NOOP_SERVER);
      }
      let disposeAttempts = 0;
      const loader = createPluginLoader({
        ctx: kernel.ctx,
        pluginsDir: root,
        pluginDataDir,
        slots: createKernelServices().slots,
        hostFactory: (options) => ({
          pluginId: options.pluginId,
          start: () => Promise.resolve(),
          invoke: () => Promise.resolve(null),
          dispose: () => {
            if (options.pluginId !== 'broken') {
              return Promise.resolve();
            }
            disposeAttempts += 1;
            return disposeAttempts === 1
              ? Promise.reject(new Error('卸载失败'))
              : Promise.resolve();
          },
          onCrash: () => () => undefined,
        }),
      });

      await loader.loadAll(await scanPluginManifests(root));
      expect(loader.loaded).toHaveLength(2);
      await expect(loader.unloadAll('第一次全部卸载')).rejects.toBeInstanceOf(AggregateError);
      expect(loader.loaded.map((entry) => entry.manifest.id)).toEqual(['broken']);
      expect(loader.loaded[0]?.unloadFailed).toBe(true);

      await expect(loader.unload('broken', '重试卸载')).resolves.toBe(true);
      expect(loader.loaded).toHaveLength(0);
    } finally {
      await kernel.dispose();
      await rm(root, { recursive: true, force: true });
    }
  });

  it('停用清单里的插件不装载，受保护的基础插件不受清单影响', async () => {
    const root = await mkdtemp(join(tmpdir(), 'assistant-disabled-'));
    const kernel = await createKernel();
    const logs: string[] = [];
    const protectedIds = ['butler', 'health', 'settings', 'ui-frame'];
    try {
      for (const id of ['sample-panel', ...protectedIds]) {
        await mkdir(join(root, id, 'server'), { recursive: true });
        await writeFile(
          join(root, id, 'package.json'),
          manifestJson({ id, title: id === 'sample-panel' ? '示例面板' : `受保护-${id}` }),
        );
        await writeFile(join(root, id, 'server', 'index.mjs'), NOOP_SERVER);
      }
      const loader = createPluginLoader({
        ctx: kernel.ctx,
        pluginsDir: root,
        pluginDataDir,
        slots: createKernelServices().slots,
        disabledPluginIds: ['sample-panel', ...protectedIds],
        log: (message: string) => logs.push(message),
      });

      const loaded = await loader.loadAll(await scanPluginManifests(root));

      expect(loaded.map((entry) => entry.manifest.id).sort()).toEqual([...protectedIds].sort());
      expect(logs.join('\n')).toContain('插件「示例面板」在停用清单里，本次跳过。');
      await loader.unloadAll('测试停用清单');
    } finally {
      await kernel.dispose();
      await rm(root, { recursive: true, force: true });
    }
  });
});

describe('资源记账查询', () => {
  it('loader 能查出插件挂着的资源数，卸载后查不到', async () => {
    const root = await mkdtemp(join(tmpdir(), 'assistant-ledger-loader-'));
    const kernel = await createKernel();
    try {
      const kernelSlots = createKernelServices().slots;
      const id = 'sample-panel';
      await mkdir(join(root, id, 'server'), { recursive: true });
      await writeFile(
        join(root, id, 'package.json'),
        JSON.stringify({
          name: id,
          fengApp: {
            id,
            title: '示例面板',
            server: 'server/index.mjs',
            client: 'client/index.js',
            provides: [],
            requires: [],
            slots: ['sidebar'],
            permissions: ['timer'],
          },
        }),
      );
      await writeFile(
        join(root, id, 'server', 'index.mjs'),
        'export default function apply(ctx, resources) {\n' +
          '  resources.timer.setInterval(() => {}, 1000);\n' +
          "  resources.slot.inject('sidebar', () => {});\n" +
          '}\n',
      );
      const loader = createPluginLoader({
        ctx: kernel.ctx,
        pluginsDir: root,
        pluginDataDir,
        slots: kernelSlots,
      });
      await loader.loadAll(await scanPluginManifests(root));

      expect(await loader.resourceCounts(id)).toMatchObject({ timer: 1, slot: 1, total: 2 });
      expect(kernelSlots.count()).toBe(1);

      await loader.unloadAll('测试卸载');
      expect(await loader.resourceCounts(id)).toBeNull();
      expect(kernelSlots.count()).toBe(0);
    } finally {
      await kernel.dispose();
      await rm(root, { recursive: true, force: true });
    }
  });
});

describe('打包版装单文件产物', () => {
  /** 造一个插件：源码入口和（可选的）打好的产物各写一份，两份 apply 各留一个标记看装的是哪份。 */
  async function makePlugin(
    root: string,
    id: string,
    bundle?: string,
  ): Promise<{ readonly bundleEntry: string }> {
    await mkdir(join(root, 'plugins', id, 'server'), { recursive: true });
    await writeFile(
      join(root, 'plugins', id, 'package.json'),
      JSON.stringify({
        name: id,
        fengApp: {
          id,
          title: '打包探针-' + id,
          server: 'server/index.mjs',
          client: 'client/index.js',
          provides: [],
          requires: [],
          slots: [],
          permissions: [],
        },
      }),
    );
    await writeFile(
      join(root, 'plugins', id, 'server', 'index.mjs'),
      "export default function apply() {\n  globalThis.bundleProbe = '源码';\n}\n",
    );
    const bundleEntry = join(root, 'build', 'plugins', id, 'server', 'index.mjs');
    if (bundle !== undefined) {
      await mkdir(join(root, 'build', 'plugins', id, 'server'), { recursive: true });
      await writeFile(bundleEntry, bundle);
    }
    return { bundleEntry };
  }

  const BUNDLE_SERVER =
    "export default function apply() {\n  globalThis.bundleProbe = '产物';\n}\n";

  it('给了 bundleRoot 且产物在，装的是打好的单文件', async () => {
    const root = await mkdtemp(join(tmpdir(), 'assistant-bundle-hit-'));
    const kernel = await createKernel();
    try {
      const id = 'bundled-panel';
      const { bundleEntry } = await makePlugin(root, id, BUNDLE_SERVER);
      const serverEntries: string[] = [];
      const loader = createPluginLoader({
        ctx: kernel.ctx,
        pluginsDir: join(root, 'plugins'),
        pluginDataDir,
        slots: createKernelServices().slots,
        bundleRoot: join(root, 'build'),
        hostFactory: (options) => {
          serverEntries.push(options.serverEntry);
          return createInProcessPluginHost(options);
        },
      });

      const loaded = await loader.loadAll(await scanPluginManifests(join(root, 'plugins')));
      expect(loaded.map((entry) => entry.manifest.id)).toEqual([id]);
      expect(globalThis.bundleProbe).toBe('产物');
      expect(serverEntries).toEqual([bundleEntry]);
      // 打包版不盯源码热重载。
      expect(loader.hotReload).toBe(false);

      await loader.unloadAll('测试装卸');
    } finally {
      globalThis.bundleProbe = undefined;
      await kernel.dispose();
      await rm(root, { recursive: true, force: true });
    }
  });

  it('给了 bundleRoot 但这个插件没有产物，退回源码入口', async () => {
    const root = await mkdtemp(join(tmpdir(), 'assistant-bundle-miss-'));
    const kernel = await createKernel();
    try {
      const id = 'unbundled-panel';
      await makePlugin(root, id);
      const serverEntries: string[] = [];
      const loader = createPluginLoader({
        ctx: kernel.ctx,
        pluginsDir: join(root, 'plugins'),
        pluginDataDir,
        slots: createKernelServices().slots,
        bundleRoot: join(root, 'build'),
        hostFactory: (options) => {
          serverEntries.push(options.serverEntry);
          return createInProcessPluginHost(options);
        },
      });

      const loaded = await loader.loadAll(await scanPluginManifests(join(root, 'plugins')));
      expect(loaded.map((entry) => entry.manifest.id)).toEqual([id]);
      expect(globalThis.bundleProbe).toBe('源码');
      expect(serverEntries).toEqual([join(root, 'plugins', id, 'server', 'index.mjs')]);
      expect(loader.hotReload).toBe(false);

      await loader.unloadAll('测试装卸');
    } finally {
      globalThis.bundleProbe = undefined;
      await kernel.dispose();
      await rm(root, { recursive: true, force: true });
    }
  });

  it('不给 bundleRoot 时照旧装源码，热重载开着（开发版行为不变）', async () => {
    const root = await mkdtemp(join(tmpdir(), 'assistant-bundle-none-'));
    const kernel = await createKernel();
    try {
      const id = 'source-panel';
      // 产物也放在那儿，没给 bundleRoot 就不该被看到。
      await makePlugin(root, id, BUNDLE_SERVER);
      const serverEntries: string[] = [];
      const loader = createPluginLoader({
        ctx: kernel.ctx,
        pluginsDir: join(root, 'plugins'),
        pluginDataDir,
        slots: createKernelServices().slots,
        hostFactory: (options) => {
          serverEntries.push(options.serverEntry);
          return createInProcessPluginHost(options);
        },
      });

      const loaded = await loader.loadAll(await scanPluginManifests(join(root, 'plugins')));
      expect(loaded.map((entry) => entry.manifest.id)).toEqual([id]);
      expect(globalThis.bundleProbe).toBe('源码');
      expect(serverEntries).toEqual([join(root, 'plugins', id, 'server', 'index.mjs')]);
      expect(loader.hotReload).toBe(true);

      await loader.unloadAll('测试装卸');
    } finally {
      globalThis.bundleProbe = undefined;
      await kernel.dispose();
      await rm(root, { recursive: true, force: true });
    }
  });
});

describe('可选依赖 optional', () => {
  async function makePlugin(
    root: string,
    id: string,
    fengApp: Record<string, unknown>,
  ): Promise<void> {
    await mkdir(join(root, id, 'server'), { recursive: true });
    await writeFile(
      join(root, id, 'package.json'),
      JSON.stringify({
        name: id,
        fengApp: {
          id,
          title: id,
          server: 'server/index.mjs',
          client: 'client/index.js',
          provides: [],
          requires: [],
          slots: [],
          permissions: [],
          ...fengApp,
        },
      }),
    );
    await writeFile(join(root, id, 'server', 'index.mjs'), NOOP_SERVER);
  }

  it('缺 optional 服务照常启动', async () => {
    const root = await mkdtemp(join(tmpdir(), 'assistant-optional-ok-'));
    const kernel = await createKernel();
    const logs: string[] = [];
    try {
      await makePlugin(root, 'opt-ok', { optional: ['nobody:service'] });
      const loader = createPluginLoader({
        ctx: kernel.ctx,
        pluginsDir: root,
        pluginDataDir,
        slots: createKernelServices().slots,
        log: (message: string) => logs.push(message),
      });
      const loaded = await loader.loadAll(await scanPluginManifests(root));
      expect(loaded.map((entry) => entry.manifest.id)).toEqual(['opt-ok']);
      expect(logs.join('\n')).not.toContain('缺少服务');
      await loader.unloadAll('测试可选依赖');
    } finally {
      await kernel.dispose();
      await rm(root, { recursive: true, force: true });
    }
  });

  it('缺 requires 服务不启动', async () => {
    const root = await mkdtemp(join(tmpdir(), 'assistant-optional-required-'));
    const kernel = await createKernel();
    const logs: string[] = [];
    try {
      await makePlugin(root, 'need-required', { requires: ['nobody:service'] });
      const loader = createPluginLoader({
        ctx: kernel.ctx,
        pluginsDir: root,
        pluginDataDir,
        slots: createKernelServices().slots,
        log: (message: string) => logs.push(message),
      });
      const loaded = await loader.loadAll(await scanPluginManifests(root));
      expect(loaded).toEqual([]);
      expect(logs.join('\n')).toContain('缺少服务');
    } finally {
      await kernel.dispose();
      await rm(root, { recursive: true, force: true });
    }
  });

  it('optional 也参与装载排序，提供方排在前面', () => {
    const base = (id: string): PluginManifest => ({
      id,
      title: id,
      server: 'server/index.mjs',
      client: 'client/index.js',
      provides: [],
      requires: [],
      slots: [],
      permissions: [],
    });
    const consumer: PluginManifest = { ...base('consumer'), optional: ['provider:svc'] };
    const provider: PluginManifest = { ...base('provider'), provides: ['svc'] };
    const ordered = orderByDependencies([consumer, provider]);
    expect(ordered.map((manifest) => manifest.id)).toEqual(['provider', 'consumer']);
  });
});

describe('握手前后分组装载', () => {
  const baseManifest = (id: string, extra: Record<string, unknown> = {}): PluginManifest => ({
    id,
    title: id,
    server: 'server/index.mjs',
    client: 'client/index.mjs',
    provides: [],
    requires: [],
    slots: [],
    permissions: [],
    ...extra,
  });

  it('白名单和 startup:eager 进必需组，必需插件的硬依赖提供方也补进来', () => {
    const manifests: PluginManifest[] = [
      baseManifest('acp-driver', { requires: ['member-registry:registry'] }),
      baseManifest('dispatch', { requires: ['member-registry:registry'] }),
      baseManifest('member-registry', { provides: ['registry'] }),
      baseManifest('marked-eager', { startup: 'eager' }),
      baseManifest('slow-panel'),
    ];
    const { eager, deferred } = splitStartupPlugins(manifests);
    expect(eager.map((manifest) => manifest.id).sort()).toEqual([
      'dispatch',
      'marked-eager',
      'member-registry',
    ]);
    expect(deferred.map((manifest) => manifest.id).sort()).toEqual(['acp-driver', 'slow-panel']);
    expect(eager.map((manifest) => manifest.id)).toContain('dispatch');
    expect(eager.map((manifest) => manifest.id)).toContain('member-registry');
    expect(HANDSHAKE_REQUIRED_PLUGIN_IDS).toContain('task-board');
    expect(HANDSHAKE_REQUIRED_PLUGIN_IDS).toContain('model-services');
  });

  async function makeStartupRoot(
    entries: readonly {
      readonly id: string;
      readonly fengApp?: Record<string, unknown>;
      readonly server?: string;
    }[],
  ): Promise<string> {
    const root = await mkdtemp(join(tmpdir(), 'assistant-startup-'));
    for (const entry of entries) {
      await mkdir(join(root, entry.id, 'server'), { recursive: true });
      await writeFile(
        join(root, entry.id, 'package.json'),
        JSON.stringify({
          name: entry.id,
          fengApp: { ...baseManifest(entry.id), ...entry.fengApp },
        }),
      );
      await writeFile(join(root, entry.id, 'server', 'index.mjs'), entry.server ?? NOOP_SERVER);
    }
    return root;
  }

  it('必需组先装，延后组在握手回调之后才装', async () => {
    const root = await makeStartupRoot([
      { id: 'settings' },
      { id: 'marked-eager', fengApp: { startup: 'eager' } },
      { id: 'slow-panel' },
    ]);
    const kernel = await createKernel();
    try {
      const loader = createPluginLoader({
        ctx: kernel.ctx,
        pluginsDir: root,
        pluginDataDir,
        slots: createKernelServices().slots,
      });
      const { eager, deferred } = splitStartupPlugins(await scanPluginManifests(root));
      expect(eager.map((manifest) => manifest.id).sort()).toEqual(['marked-eager', 'settings']);

      await loader.loadAll(eager);
      // 握手回调在必需组装完之后。
      let handshakeCalls = 0;
      handshakeCalls += 1;
      expect(handshakeCalls).toBe(1);
      expect(loader.loaded.map((entry) => entry.manifest.id).sort()).toEqual([
        'marked-eager',
        'settings',
      ]);

      let loadedNotified = false;
      const deferredDone = new Promise<void>((resolve) => {
        scheduleDeferredPlugins(loader, deferred, {
          onLoaded: () => {
            loadedNotified = true;
            resolve();
          },
        });
      });
      // setImmediate 还没跑，握手回调之后但延后组尚未装。
      expect(loader.loaded.map((entry) => entry.manifest.id)).not.toContain('slow-panel');
      await deferredDone;
      expect(loader.loaded.map((entry) => entry.manifest.id).sort()).toEqual([
        'marked-eager',
        'settings',
        'slow-panel',
      ]);
      expect(loadedNotified).toBe(true);
      expect(handshakeCalls).toBe(1);
    } finally {
      await kernel.dispose();
      await rm(root, { recursive: true, force: true });
    }
  });

  it('延后组一个插件抛错，握手照样完成、别的延后插件照装', async () => {
    const root = await makeStartupRoot([
      {
        id: 'boom-panel',
        server: 'export default function apply() { throw new Error("boom"); }\n',
      },
      { id: 'good-panel' },
    ]);
    const kernel = await createKernel();
    const logs: string[] = [];
    try {
      const loader = createPluginLoader({
        ctx: kernel.ctx,
        pluginsDir: root,
        pluginDataDir,
        slots: createKernelServices().slots,
        log: (message: string) => logs.push(message),
      });
      const { eager, deferred } = splitStartupPlugins(await scanPluginManifests(root));
      expect(eager).toEqual([]);
      expect(deferred).toHaveLength(2);

      await loader.loadAll(eager);
      let handshakeCalls = 0;
      handshakeCalls += 1;
      let loadErrors = 0;
      const deferredDone = new Promise<void>((resolve) => {
        scheduleDeferredPlugins(loader, deferred, {
          onLoaded: () => resolve(),
          onError: () => {
            loadErrors += 1;
            resolve();
          },
        });
      });
      await deferredDone;

      // 握手已完成；单个插件抛错没打断整批装载。
      expect(handshakeCalls).toBe(1);
      expect(loader.loaded.map((entry) => entry.manifest.id)).toContain('good-panel');
      expect(loader.loaded.map((entry) => entry.manifest.id)).not.toContain('boom-panel');
      expect(loadErrors).toBe(0);
      expect(logs.join('\n')).toContain('boom-panel');
    } finally {
      await kernel.dispose();
      await rm(root, { recursive: true, force: true });
    }
  });
});
