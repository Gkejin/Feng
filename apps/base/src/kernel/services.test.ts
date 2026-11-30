import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createKernel } from './index';
import { createPluginLoader, orderByDependencies, scanPluginManifests } from './loader';
import { createKernelServices, createSlotService } from './services';

declare global {
  var slotMounts: number | undefined;
}

function packageJson(id: string, requires: readonly string[]): string {
  return JSON.stringify({
    name: id,
    fengApp: {
      id,
      title: id,
      server: 'server/index.mjs',
      client: 'client/index.mjs',
      provides: [],
      requires,
      slots: ['sidebar'],
      permissions: [],
    },
  });
}

const SLOT_PLUGIN = `
globalThis.slotMounts ??= 0;
export default function apply(ctx, resources) {
  globalThis.slotMounts += 1;
  resources.slot.inject('sidebar', () => {});
  ctx.effect(
    () => () => {
      globalThis.slotMounts -= 1;
    },
    'slot-mount-count',
  );
}
`;

const NEVER_RUNS = `
export default function apply() {
  throw new Error('缺依赖的插件不该被启动');
}
`;

let pluginsDir: string;
let pluginDataDir: string;

beforeAll(async () => {
  globalThis.slotMounts = 0;
  pluginsDir = await mkdtemp(join(tmpdir(), 'assistant-services-'));
  pluginDataDir = await mkdtemp(join(tmpdir(), 'assistant-plugin-data-'));
  for (const [id, source, requires] of [
    ['slot-user', SLOT_PLUGIN, ['logger', 'events']],
    ['missing-dep', NEVER_RUNS, ['不存在的服务']],
  ] as const) {
    await mkdir(join(pluginsDir, id, 'server'), { recursive: true });
    await writeFile(join(pluginsDir, id, 'package.json'), packageJson(id, requires));
    await writeFile(join(pluginsDir, id, 'server', 'index.mjs'), source);
  }
});

afterAll(async () => {
  await rm(pluginsDir, { recursive: true, force: true });
  await rm(pluginDataDir, { recursive: true, force: true });
});

describe('createSlotService', () => {
  it('注入可释放，计数随释放归零', async () => {
    const slots = createSlotService();
    const first = slots.inject('sidebar', 'a', () => undefined);
    slots.inject('statusbar', 'b', () => undefined);
    expect(slots.count()).toBe(2);
    expect(slots.owners('sidebar')).toEqual(['a']);

    await first.dispose();
    expect(slots.count()).toBe(1);
    expect(slots.owners('sidebar')).toEqual([]);
    await first.dispose();
    expect(slots.count()).toBe(1);
  });
});

describe('createKernelServices', () => {
  it('依赖满足的插件能注入服务，卸载后挂载点归零', async () => {
    const kernel = await createKernel();
    const kernelSlots = createKernelServices().slots;
    const logs: string[] = [];
    const loader = createPluginLoader({
      ctx: kernel.ctx,
      pluginsDir,
      pluginDataDir,
      slots: kernelSlots,
      log: (message: string) => logs.push(message),
    });

    const loaded = await loader.loadAll(await scanPluginManifests(pluginsDir));
    expect(loaded.map((plugin: { manifest: { id: string } }) => plugin.manifest.id)).toEqual([
      'slot-user',
    ]);
    expect(kernelSlots.count()).toBe(1);
    expect(globalThis.slotMounts).toBe(1);

    await loader.unloadAll('测试卸载');
    expect(kernelSlots.count()).toBe(0);
    expect(globalThis.slotMounts).toBe(0);

    await kernel.dispose();
    expect((kernel.ctx as unknown as Record<string, unknown>)['slots']).toBeUndefined();
  });

  it('缺依赖的插件不启动，给人话提示', async () => {
    const kernel = await createKernel();
    const kernelSlots = createKernelServices().slots;
    const logs: string[] = [];
    const loader = createPluginLoader({
      ctx: kernel.ctx,
      pluginsDir,
      pluginDataDir,
      slots: kernelSlots,
      log: (message: string) => logs.push(message),
    });

    const loaded = await loader.loadAll(await scanPluginManifests(pluginsDir));
    expect(loaded).toHaveLength(1);
    expect(logs.join('\n')).toContain('缺少服务：不存在的服务');

    await loader.unloadAll('测试卸载');
    await kernel.dispose();
  });
});

declare global {
  var consumerSaw: string | undefined;
}

const PROVIDER = `
export default function apply(ctx, resources) {
  resources.provide('thing', { value: 'provided' });
}
`;

const CONSUMER = `
export default function apply(ctx) {
  globalThis.consumerSaw = ctx['z-provider:thing']?.value;
}
`;

function manifestOf(id: string, provides: readonly string[], requires: readonly string[]) {
  return {
    id,
    title: id,
    server: 'server/index.mjs',
    client: 'client/index.mjs',
    provides,
    requires,
    slots: [],
    permissions: [],
  };
}

describe('装载顺序', () => {
  it('要别家服务的插件排在提供方后面装：目录顺序在前也能起来', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'assistant-order-'));
    const dataDir = await mkdtemp(join(tmpdir(), 'assistant-order-data-'));
    for (const [id, provides, requires, source] of [
      ['a-consumer', [], ['z-provider:thing'], CONSUMER],
      ['z-provider', ['thing'], [], PROVIDER],
    ] as const) {
      await mkdir(join(dir, id, 'server'), { recursive: true });
      await writeFile(
        join(dir, id, 'package.json'),
        JSON.stringify({ name: id, fengApp: manifestOf(id, provides, requires) }),
      );
      await writeFile(join(dir, id, 'server', 'index.mjs'), source);
    }
    globalThis.consumerSaw = undefined;
    const kernel = await createKernel();
    const logs: string[] = [];
    const loader = createPluginLoader({
      ctx: kernel.ctx,
      pluginsDir: dir,
      pluginDataDir: dataDir,
      slots: createKernelServices().slots,
      log: (message: string) => logs.push(message),
    });
    try {
      const manifests = await scanPluginManifests(dir);
      expect(manifests.map((manifest) => manifest.id)).toEqual(['a-consumer', 'z-provider']);
      const loaded = await loader.loadAll(manifests);
      expect(loaded.map((plugin) => plugin.manifest.id)).toEqual(['z-provider', 'a-consumer']);
      expect(logs.join('\n')).not.toContain('缺少服务');
      expect(globalThis.consumerSaw).toBe('provided');
    } finally {
      await loader.unloadAll('测试卸载');
      await kernel.dispose();
      await rm(dir, { recursive: true, force: true });
      await rm(dataDir, { recursive: true, force: true });
    }
  });

  it('成环时每个插件只排一次，要的服务没人提供时不影响顺序', () => {
    const order = orderByDependencies([
      manifestOf('a', ['x'], ['b:y']),
      manifestOf('b', ['y'], ['a:x']),
      manifestOf('c', [], ['nobody:z']),
    ]).map((manifest) => manifest.id);
    expect(order).toEqual(['b', 'a', 'c']);
  });
});
