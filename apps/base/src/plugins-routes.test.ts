import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { describe, expect, it } from 'vitest';
import { pluginClientEntries, resolvePluginClientFile } from './plugins-routes';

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
