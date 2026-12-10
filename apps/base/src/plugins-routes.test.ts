import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { describe, expect, it } from 'vitest';
import { pluginCatalog, pluginClientEntries, resolvePluginClientFile } from './plugins-routes';

const PLUGINS_DIR = 'D:/repo/plugins';

describe('resolvePluginClientFile', () => {
  it('把公开路径映射到插件编译产物', async () => {
    const root = await mkdtemp(join(tmpdir(), 'assistant-dist-'));
    try {
      await mkdir(join(root, 'sample-panel', 'dist', 'client'), { recursive: true });
      await writeFile(join(root, 'sample-panel', 'dist', 'client', 'index.js'), 'export {}');
      expect(resolvePluginClientFile(root, '/plugins/sample-panel/client/index.js')).toMatch(
        /sample-panel[\\/]dist[\\/]client[\\/]index\.js$/,
      );
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it.each([
    '/plugins/../secret/client/index.js',
    '/plugins/sample-panel/client/../../secret.js',
    '/plugins/sample-panel/server/index.js',
    '/plugins/sample-panel/client/%2e%2e/secret.js',
    '/plugins/sample-panel/client',
    // Windows 上 path.resolve 见到盘符段会直接跳到那个盘的根，`C:` 一类段必须挡掉。
    '/plugins/sample-panel/client/C:/Windows/win.ini',
    '/plugins/sample-panel/client/c:/Users/me/.ssh/id_rsa',
    '/plugins/any/client/C:/Windows/win.ini',
  ])('危险或越界路径返回 null：%s', (pathname) => {
    expect(resolvePluginClientFile(PLUGINS_DIR, pathname)).toBeNull();
  });

  it('dist 分支也要求结果落在插件自己的 client 目录里', async () => {
    const root = await mkdtemp(join(tmpdir(), 'assistant-contain-'));
    try {
      await mkdir(join(root, 'in', 'dist', 'client'), { recursive: true });
      await writeFile(join(root, 'in', 'dist', 'client', 'index.js'), 'export {}');
      // 目录里真实存在的文件能取到
      expect(resolvePluginClientFile(root, '/plugins/in/client/index.js')).toContain('index.js');
      // 拼到插件目录之外、但外部确实存在的文件（win.ini 在 Windows 上必定存在）必须取不到
      const outside = process.platform === 'win32' ? '/plugins/in/client/C:/Windows/win.ini' : '';
      if (outside !== '') {
        expect(resolvePluginClientFile(root, outside)).toBeNull();
      }
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});

describe('pluginClientEntries', () => {
  it('只列出带客户端入口的已加载插件', () => {
    const manifests = [
      {
        id: 'sample-panel',
        title: '示例面板',
        server: 'dist/server/index.js',
        client: 'dist/client/index.js',
        provides: [],
        requires: [],
        slots: ['sidebar'],
        permissions: [],
      },
      {
        id: 'empty',
        title: '没有客户端',
        server: 'dist/server/index.js',
        client: '',
        provides: [],
        requires: [],
        slots: [],
        permissions: [],
      },
    ];
    expect(pluginClientEntries(manifests)).toEqual([
      {
        pluginId: 'sample-panel',
        title: '示例面板',
        url: '/plugins/sample-panel/client/index.js',
      },
    ]);
  });
});

describe('pluginCatalog', () => {
  function manifest(
    id: string,
    overrides: {
      provides?: string[];
      requires?: string[];
      optional?: string[];
      client?: string;
      summary?: string;
      category?: string;
    } = {},
  ) {
    return {
      id,
      title: `${id} 插件`,
      server: 'dist/server/index.js',
      client: overrides.client ?? '',
      provides: overrides.provides ?? [],
      requires: overrides.requires ?? [],
      ...(overrides.optional === undefined ? {} : { optional: overrides.optional }),
      ...(overrides.summary === undefined ? {} : { summary: overrides.summary }),
      ...(overrides.category === undefined ? {} : { category: overrides.category }),
      slots: [],
      permissions: [],
    };
  }

  it('没客户端入口的插件也列出', () => {
    const manifests = [manifest('groups'), manifest('chat', { client: 'client/index.mjs' })];
    expect(pluginCatalog(manifests).map((entry) => entry.pluginId)).toEqual(['groups', 'chat']);
    expect(pluginCatalog(manifests)[0]).toEqual({
      pluginId: 'groups',
      title: 'groups 插件',
      requires: [],
    });
  });

  it('能对上别的插件 provides 的才算依赖，对不上的不算', () => {
    const manifests = [
      manifest('member-registry', { provides: ['registry'] }),
      manifest('acp-driver', {
        requires: ['member-registry:registry', 'approvals:store', 'nobody:service'],
      }),
      manifest('approvals', { requires: ['approvals:store'] }),
    ];
    expect(pluginCatalog(manifests)).toEqual([
      { pluginId: 'member-registry', title: 'member-registry 插件', requires: [] },
      { pluginId: 'acp-driver', title: 'acp-driver 插件', requires: ['member-registry'] },
      { pluginId: 'approvals', title: 'approvals 插件', requires: [] },
    ]);
  });

  it('optional 不算依赖，也不含自己', () => {
    const manifests = [
      manifest('settings', { provides: ['service'] }),
      manifest('task-center', {
        provides: ['store'],
        requires: ['settings:service', 'settings:service', 'task-center:store'],
        optional: ['settings:service'],
      }),
    ];
    expect(pluginCatalog(manifests)[1]).toEqual({
      pluginId: 'task-center',
      title: 'task-center 插件',
      requires: ['settings'],
    });
  });

  it('清单写了 summary 时目录那行带上同样的一句说明', () => {
    const manifests = [
      manifest('task-center', { summary: '记下要办的事，到点提醒' }),
      manifest('groups'),
    ];
    const entries = pluginCatalog(manifests);
    expect(entries[0]).toEqual({
      pluginId: 'task-center',
      title: 'task-center 插件',
      summary: '记下要办的事，到点提醒',
      requires: [],
    });
    expect(entries[1]?.summary).toBeUndefined();
  });

  it('清单没写 summary 时那行没有 summary 这个键', () => {
    const entry = pluginCatalog([manifest('groups')])[0];
    expect(entry).not.toHaveProperty('summary');
    expect(entry).toEqual({ pluginId: 'groups', title: 'groups 插件', requires: [] });
  });

  it('清单写了 category 时目录那行带上同一个分类', () => {
    const manifests = [
      manifest('memory', { category: '工作台' }),
      manifest('groups', { category: '成员' }),
    ];
    const entries = pluginCatalog(manifests);
    expect(entries[0]).toEqual({
      pluginId: 'memory',
      title: 'memory 插件',
      category: '工作台',
      requires: [],
    });
    expect(entries[1]?.category).toBe('成员');
  });

  it('清单没写 category 时那行没有 category 这个键', () => {
    const entry = pluginCatalog([manifest('groups')])[0];
    expect(entry).not.toHaveProperty('category');
    expect(entry).toEqual({ pluginId: 'groups', title: 'groups 插件', requires: [] });
  });

  it('关掉的插件仍列在目录里，并标明没装', () => {
    const manifests = [manifest('canvas'), manifest('groups')];
    const entries = pluginCatalog(manifests, new Set(['groups']));
    expect(entries.map((entry) => entry.pluginId)).toEqual(['canvas', 'groups']);
    expect(entries[0]).toMatchObject({ pluginId: 'canvas', installed: false });
    expect(entries[1]).toMatchObject({ pluginId: 'groups', installed: true });
  });

  it('关掉再开回来，目录那行从没装变回装着', () => {
    const manifests = [manifest('canvas'), manifest('groups')];
    const installed = new Set(['canvas', 'groups']);
    const rowOf = () =>
      pluginCatalog(manifests, installed).find((entry) => entry.pluginId === 'canvas');
    expect(rowOf()).toMatchObject({ installed: true });
    installed.delete('canvas');
    expect(rowOf()).toMatchObject({ pluginId: 'canvas', installed: false });
    installed.add('canvas');
    expect(rowOf()).toMatchObject({ pluginId: 'canvas', installed: true });
  });
});

describe('源码目录回退', () => {
  it('开发开关打开时，dist 里没有的探针文件从源码 client 目录供出', async () => {
    const root = await mkdtemp(join(tmpdir(), 'assistant-probe-'));
    try {
      await mkdir(join(root, 'sample-panel', 'client'), { recursive: true });
      const source = join(root, 'sample-panel', 'client', 'panel.json');
      await writeFile(source, '{"text":"示例面板已就绪"}');
      expect(
        resolvePluginClientFile(root, '/plugins/sample-panel/client/panel.json', {
          allowSourceFallback: true,
        }),
      ).toBe(source);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('默认不回落源码 client，生产构建不能把插件源码供出去', async () => {
    const root = await mkdtemp(join(tmpdir(), 'assistant-prod-'));
    try {
      await mkdir(join(root, 'sample-panel', 'client'), { recursive: true });
      await writeFile(
        join(root, 'sample-panel', 'client', 'panel.json'),
        '{"text":"示例面板已就绪"}',
      );
      expect(resolvePluginClientFile(root, '/plugins/sample-panel/client/panel.json')).toBeNull();
      expect(
        resolvePluginClientFile(root, '/plugins/sample-panel/client/panel.json', {
          allowSourceFallback: false,
        }),
      ).toBeNull();
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
