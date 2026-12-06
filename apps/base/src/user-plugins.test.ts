import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { PluginManifest } from '@feng/contracts';
import {
  classifyUserPluginPath,
  createUserPluginManager,
  scanUserPlugins,
  userPluginViews,
  wantedUserPluginIds,
} from './user-plugins';

const roots: string[] = [];
afterEach(() => {
  // 测试自己建的临时目录当场永久删。
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function tempRoot(): string {
  const root = mkdtempSync(join(tmpdir(), 'feng-user-plugins-'));
  roots.push(root);
  return root;
}

function plugin(root: string, folder: string, fengApp: unknown): void {
  mkdirSync(join(root, folder, 'server'), { recursive: true });
  writeFileSync(join(root, folder, 'package.json'), JSON.stringify({ fengApp }), 'utf8');
  writeFileSync(join(root, folder, 'server', 'index.mjs'), 'export default () => {};\n', 'utf8');
}

function manifest(id: string, title = id): Record<string, unknown> {
  return {
    id,
    title,
    server: 'server/index.mjs',
    client: 'client/index.html',
    provides: [],
    requires: [],
    slots: [],
    permissions: [],
  };
}

describe('扫数据文件夹里的插件', () => {
  it('能装的带清单；文件夹名对不上、撞了内置、清单写错、没有清单的说清原因', async () => {
    const root = tempRoot();
    plugin(root, '今日待办', manifest('今日待办', '今日待办'));
    plugin(root, '起错名', manifest('别的名字'));
    plugin(root, 'memory', manifest('memory'));
    plugin(root, '清单坏了', { id: '清单坏了' });
    mkdirSync(join(root, '空文件夹'));
    mkdirSync(join(root, '.藏起来的'));
    const entries = await scanUserPlugins(root, new Set(['memory']));
    const byFolder = new Map(entries.map((entry) => [entry.folder, entry]));
    expect([...byFolder.keys()].sort()).toEqual(
      ['memory', '今日待办', '清单坏了', '空文件夹', '起错名'].sort(),
    );
    expect(byFolder.get('今日待办')?.manifest?.title).toBe('今日待办');
    expect(byFolder.get('今日待办')?.problem).toBeNull();
    expect(byFolder.get('起错名')?.problem).toContain('文件夹名要和清单里的编号一样');
    expect(byFolder.get('memory')?.problem).toContain('和内置插件撞了');
    expect(byFolder.get('清单坏了')?.problem).toContain('缺字段 title');
    expect(byFolder.get('空文件夹')?.problem).toContain('没有 package.json');
    for (const folder of ['起错名', 'memory', '清单坏了', '空文件夹']) {
      expect(byFolder.get(folder)?.manifest).toBeNull();
    }
  });

  it('文件夹不在就当没有插件', async () => {
    expect(await scanUserPlugins(join(tempRoot(), '没有这个'), new Set())).toEqual([]);
  });

  it('坏 JSON、没有 package.json、缺字段各说清原因', async () => {
    const root = tempRoot();
    mkdirSync(join(root, '坏JSON'));
    writeFileSync(join(root, '坏JSON', 'package.json'), '{ 这不是 JSON', 'utf8');
    mkdirSync(join(root, '没清单'));
    mkdirSync(join(root, '缺字段'));
    writeFileSync(
      join(root, '缺字段', 'package.json'),
      JSON.stringify({ fengApp: { id: '缺字段' } }),
      'utf8',
    );
    const entries = await scanUserPlugins(root, new Set());
    const byFolder = new Map(entries.map((entry) => [entry.folder, entry]));
    const badJson = byFolder.get('坏JSON')?.problem ?? '';
    expect(badJson).toContain('package.json 不是合法 JSON：');
    expect(badJson.length).toBeGreaterThan('package.json 不是合法 JSON：'.length);
    expect(byFolder.get('没清单')?.problem).toBe('没有 package.json');
    expect(byFolder.get('缺字段')?.problem).toBe('缺字段 title');
  });

  it('两个插件标题重了，后一个不装并说清原因', async () => {
    const root = tempRoot();
    plugin(root, 'a', manifest('a', '同名'));
    plugin(root, 'b', manifest('b', '同名'));
    const entries = await scanUserPlugins(root, new Set());
    const byFolder = new Map(entries.map((entry) => [entry.folder, entry]));
    expect(byFolder.get('a')?.manifest).not.toBeNull();
    expect(byFolder.get('a')?.problem).toBeNull();
    expect(byFolder.get('b')?.problem).toContain('标题「同名」和另一个插件重了');
    expect(byFolder.get('b')?.manifest).toBeNull();
    expect(wantedUserPluginIds(entries, ['a', 'b'], [])).toEqual(['a']);
  });
});

describe('状态和该装哪些', () => {
  it('没点装上的等确认，点了的装着；停用、没起来、装不了的分开写', async () => {
    const root = tempRoot();
    for (const id of ['甲', '乙', '丙', '丁']) plugin(root, id, manifest(id));
    plugin(root, '坏', { id: '坏' });
    const entries = await scanUserPlugins(root, new Set());
    expect(wantedUserPluginIds(entries, ['乙', '丙', '丁', '坏'], ['丙'])).toEqual(['丁', '乙']);
    const views = userPluginViews(entries, {
      approved: ['乙', '丙', '丁', '坏'],
      disabled: ['丙'],
      loaded: new Set(['乙']),
      failures: new Map([['丁', '入口加载失败']]),
    });
    const stateOf = new Map(views.map((view) => [view.id, view]));
    expect(stateOf.get('甲')?.state).toBe('pending');
    expect(stateOf.get('乙')?.state).toBe('loaded');
    expect(stateOf.get('丙')?.state).toBe('disabled');
    expect(stateOf.get('丁')).toMatchObject({ state: 'failed', reason: '入口加载失败' });
    expect(stateOf.get('坏')?.state).toBe('invalid');
  });
});

describe('文件变动怎么归类', () => {
  it('加删文件夹、改清单要重扫；server、client 下的只动那一个插件；日志不算', () => {
    expect(classifyUserPluginPath('今日待办')).toEqual({ kind: 'rescan' });
    expect(classifyUserPluginPath('今日待办\\package.json')).toEqual({ kind: 'rescan' });
    expect(classifyUserPluginPath('今日待办/server/index.mjs')).toEqual({
      kind: 'server',
      pluginId: '今日待办',
      file: 'server/index.mjs',
    });
    expect(classifyUserPluginPath('今日待办/client/main.js')).toMatchObject({ kind: 'client' });
    expect(classifyUserPluginPath('今日待办/dist/client/main.js')).toMatchObject({
      kind: 'client',
    });
    expect(classifyUserPluginPath('今日待办/server/运行.log')).toBeNull();
    expect(classifyUserPluginPath('今日待办/README.md')).toBeNull();
    expect(classifyUserPluginPath('.藏起来的/package.json')).toBeNull();
  });
});

interface FakeLoader {
  loaded: { manifest: PluginManifest }[];
  calls: string[];
  load(manifests: readonly PluginManifest[], id: string): Promise<unknown>;
  unload(id: string): Promise<unknown>;
  reload(manifests: readonly PluginManifest[], id: string): Promise<unknown>;
}

function fakeLoader(
  broken: ReadonlySet<string> = new Set(),
  reloadBroken: ReadonlySet<string> = new Set(),
): FakeLoader {
  const loader: FakeLoader = {
    loaded: [],
    calls: [],
    load(manifests, id) {
      loader.calls.push(`装 ${id}`);
      const found = manifests.find((item) => item.id === id);
      if (found === undefined || broken.has(id)) return Promise.resolve(null);
      loader.loaded.push({ manifest: found });
      return Promise.resolve({ manifest: found });
    },
    unload(id) {
      loader.calls.push(`卸 ${id}`);
      loader.loaded = loader.loaded.filter((item) => item.manifest.id !== id);
      return Promise.resolve(true);
    },
    reload(manifests, id) {
      loader.calls.push(`重载 ${id}`);
      if (reloadBroken.has(id)) return Promise.resolve(null);
      const found = manifests.find((item) => item.id === id);
      loader.loaded = loader.loaded.filter((item) => item.manifest.id !== id);
      if (found !== undefined) loader.loaded.push({ manifest: found });
      return Promise.resolve(found === undefined ? null : { manifest: found });
    },
  };
  return loader;
}

describe('装卸管理', () => {
  it('启动只装点过装上的；设置里点了装上马上装，停用了马上卸；降档启动一个都不装', async () => {
    const root = tempRoot();
    plugin(root, '甲', manifest('甲'));
    plugin(root, '乙', manifest('乙'));
    const settings = { approved: ['甲'], disabled: [] as string[] };
    const loader = fakeLoader();
    let changes = 0;
    const manager = createUserPluginManager({
      root,
      builtinIds: new Set(),
      loader,
      settings: () => settings,
      enabled: true,
      onStateChanged: () => {
        changes += 1;
      },
      onClientChanged: () => undefined,
      log: () => undefined,
      settleMs: 20,
    });
    try {
      await manager.start();
      expect(loader.calls).toEqual(['装 甲']);
      expect(manager.dirOf('甲')).toBe(join(root, '甲'));
      expect(manager.isUserPlugin('乙')).toBe(true);
      expect(manager.isUserPlugin('memory')).toBe(false);
      expect(manager.views().find((view) => view.id === '乙')?.state).toBe('pending');

      settings.approved = ['甲', '乙'];
      await manager.reconcile();
      expect(loader.calls).toEqual(['装 甲', '装 乙']);

      settings.disabled = ['甲'];
      await manager.reconcile();
      expect(loader.calls.at(-1)).toBe('卸 甲');
      expect(manager.views().find((view) => view.id === '甲')?.state).toBe('disabled');
      expect(changes).toBeGreaterThanOrEqual(3);
    } finally {
      await manager.close();
    }

    const degraded = fakeLoader();
    const safe = createUserPluginManager({
      root,
      builtinIds: new Set(),
      loader: degraded,
      settings: () => ({ approved: ['甲', '乙'], disabled: [] }),
      enabled: false,
      onStateChanged: () => undefined,
      onClientChanged: () => undefined,
      log: () => undefined,
    });
    await safe.start();
    await safe.close();
    expect(degraded.calls).toEqual([]);
  });

  it('一件卸失败不打断其余，失败原因写进状态并照样广播', async () => {
    const root = tempRoot();
    plugin(root, '甲', manifest('甲'));
    plugin(root, '乙', manifest('乙'));
    const settings = { approved: ['甲', '乙'], disabled: [] as string[] };
    const loader = fakeLoader();
    loader.unload = (id) => {
      loader.calls.push('卸 ' + id);
      if (id === '甲') return Promise.reject(new Error('卸不下来'));
      loader.loaded = loader.loaded.filter((item) => item.manifest.id !== id);
      return Promise.resolve(true);
    };
    let changes = 0;
    const manager = createUserPluginManager({
      root,
      builtinIds: new Set(),
      loader,
      settings: () => settings,
      enabled: true,
      onStateChanged: () => {
        changes += 1;
      },
      onClientChanged: () => undefined,
      log: () => undefined,
      settleMs: 20,
    });
    try {
      await manager.start();
      expect(loader.calls).toEqual(['装 甲', '装 乙']);
      const changesBefore = changes;
      settings.disabled = ['甲', '乙'];
      await manager.reconcile();
      expect(loader.calls).toEqual(['装 甲', '装 乙', '卸 甲', '卸 乙']);
      expect(loader.loaded.map((item) => item.manifest.id)).toEqual(['甲']);
      expect(changes).toBeGreaterThan(changesBefore);

      settings.approved = ['甲'];
      settings.disabled = [];
      const failed = manager.views().find((view) => view.id === '甲');
      expect(failed).toMatchObject({ state: 'failed' });
      expect(failed?.reason).toContain('卸不下来');
    } finally {
      await manager.close();
    }
  });

  it('点了装上却没起来，写进状态说清；后来删掉文件夹就卸掉', async () => {
    const root = tempRoot();
    plugin(root, '甲', manifest('甲'));
    plugin(root, '坏', manifest('坏'));
    const loader = fakeLoader(new Set(['坏']));
    const manager = createUserPluginManager({
      root,
      builtinIds: new Set(),
      loader,
      settings: () => ({ approved: ['甲', '坏'], disabled: [] }),
      enabled: true,
      onStateChanged: () => undefined,
      onClientChanged: () => undefined,
      log: () => undefined,
      settleMs: 20,
    });
    try {
      await manager.start();
      expect(manager.views().find((view) => view.id === '坏')).toMatchObject({
        state: 'failed',
      });
      rmSync(join(root, '甲'), { recursive: true, force: true });
      await expect
        .poll(() => loader.calls.includes('卸 甲'), { timeout: 5_000, interval: 50 })
        .toBe(true);
      expect(manager.isUserPlugin('甲')).toBe(false);
    } finally {
      await manager.close();
    }
  });

  it('文件改动触发重载失败时，广播失败和原因，不广播已加载', async () => {
    const root = tempRoot();
    plugin(root, '甲', manifest('甲'));
    const loader = fakeLoader(new Set(), new Set(['甲']));
    const states: { id: string; state: string; reason: string | undefined }[] = [];
    const manager = createUserPluginManager({
      root,
      builtinIds: new Set(),
      loader,
      settings: () => ({ approved: ['甲'], disabled: [] }),
      enabled: true,
      onStateChanged: () => {
        const view = manager.views().find((item) => item.id === '甲');
        if (view !== undefined)
          states.push({ id: view.id, state: view.state, reason: view.reason });
      },
      onClientChanged: () => undefined,
      log: () => undefined,
      settleMs: 20,
    });
    try {
      await manager.start();
      expect(states.at(-1)?.state).toBe('loaded');
      writeFileSync(join(root, '甲', 'server', 'extra.mjs'), 'export const x = 1;\n', 'utf8');
      await expect
        .poll(() => loader.calls.includes('重载 甲'), { timeout: 5_000, interval: 50 })
        .toBe(true);
      await expect
        .poll(() => states.at(-1)?.state, { timeout: 5_000, interval: 50 })
        .toBe('failed');
      expect(states.at(-1)?.reason).toContain('重载失败');
      expect(manager.views().find((view) => view.id === '甲')?.state).toBe('failed');
    } finally {
      await manager.close();
    }
  });
});

describe('一次放开多个插件按依赖顺序装', () => {
  it('消费者排在提供方前面时两个都装得上', async () => {
    const root = tempRoot();
    plugin(root, 'a-consumer', {
      ...manifest('a-consumer'),
      requires: ['b-provider:registry'],
    });
    plugin(root, 'b-provider', {
      ...manifest('b-provider'),
      provides: ['registry'],
    });
    const loader: FakeLoader = {
      loaded: [],
      calls: [],
      load(manifests, id) {
        const found = manifests.find((item) => item.id === id);
        if (found === undefined) return Promise.resolve(null);
        // 模拟真实装载器：硬依赖的服务还没装上就装不上。
        const provided = new Set<string>();
        for (const entry of loader.loaded) {
          for (const name of entry.manifest.provides) {
            provided.add(entry.manifest.id + ':' + name);
          }
        }
        if (found.requires.some((service) => !provided.has(service))) {
          return Promise.resolve(null);
        }
        loader.loaded.push({ manifest: found });
        return Promise.resolve({ manifest: found });
      },
      unload(id) {
        loader.loaded = loader.loaded.filter((item) => item.manifest.id !== id);
        return Promise.resolve(true);
      },
      reload(manifests, id) {
        const found = manifests.find((item) => item.id === id);
        loader.loaded = loader.loaded.filter((item) => item.manifest.id !== id);
        if (found !== undefined) loader.loaded.push({ manifest: found });
        return Promise.resolve(found === undefined ? null : { manifest: found });
      },
    };
    const manager = createUserPluginManager({
      root,
      builtinIds: new Set(),
      loader,
      settings: () => ({ approved: ['a-consumer', 'b-provider'], disabled: [] }),
      enabled: true,
      onStateChanged: () => undefined,
      onClientChanged: () => undefined,
      log: () => undefined,
      settleMs: 20,
    });
    try {
      await manager.start();
      // wanted 按文件夹顺序：a-consumer 排在 b-provider 前面；修复后两个都在已装清单里。
      expect(loader.loaded.map((entry) => entry.manifest.id).sort()).toEqual([
        'a-consumer',
        'b-provider',
      ]);
      expect(manager.views().find((view) => view.id === 'a-consumer')?.state).toBe('loaded');
      expect(manager.views().find((view) => view.id === 'b-provider')?.state).toBe('loaded');
    } finally {
      await manager.close();
    }
  });
});
