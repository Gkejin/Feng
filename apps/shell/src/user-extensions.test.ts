import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { TOKEN_HEADER } from '@feng/contracts';
import { getUserPlugins, listUserThemes, type ThemeFileDeps } from './user-extensions';

const dir = join('D:', '数据', '设置', '主题');
const good = (name: string): string =>
  `:root[data-theme-custom='${name}'][data-theme='light'] { --c-canvas: #f1ebde; }`;

/** 假的主题文件夹：文件名 → 内容；给数字的是只报大小、读的时候出错。 */
function fakeDir(files: Readonly<Record<string, string | number>>): ThemeFileDeps {
  return {
    readdir: () => Promise.resolve(Object.keys(files)),
    size: (path) => {
      const value = files[path.slice(dir.length + 1)];
      return Promise.resolve(typeof value === 'number' ? value : (value ?? '').length);
    },
    read: (path) => {
      const value = files[path.slice(dir.length + 1)];
      return typeof value === 'string'
        ? Promise.resolve(value)
        : Promise.reject(new Error('被占用'));
    },
  };
}

describe('主题文件夹里的主题', () => {
  it('只列 .css，按名字排；能用的带上整份样式，写错的说清原因', async () => {
    const views = await listUserThemes(
      dir,
      fakeDir({
        '暖纸.css': good('暖纸'),
        '说明.md': '# 主题',
        'Blue.CSS': good('Blue'),
        '坏.css': "@import url('x.css');",
      }),
    );
    // 按中文的读音排：坏（huai）在暖（nuan）前面，英文名排在中文后面。
    expect(views.map((view) => view.name)).toEqual(['坏', '暖纸', 'Blue']);
    expect(views[1]).toEqual({ name: '暖纸', file: join(dir, '暖纸.css'), css: good('暖纸') });
    expect(views[0]).toEqual({
      name: '坏',
      file: join(dir, '坏.css'),
      problem: '不能用 @import：主题只放颜色变量',
    });
  });

  it('太大的不读，读不了的说清原因；文件夹不在就是一份都没有', async () => {
    const views = await listUserThemes(dir, fakeDir({ '大.css': 70 * 1024 + 1, '锁.css': 10 }));
    expect(views).toEqual([
      {
        name: '大',
        file: join(dir, '大.css'),
        problem: '文件太大（71 KB），主题只放颜色变量，64 KB 以内',
      },
      { name: '锁', file: join(dir, '锁.css'), problem: '读不了：被占用' },
    ]);
    const missing: ThemeFileDeps = {
      readdir: () => Promise.reject(new Error('ENOENT')),
      size: () => Promise.resolve(0),
      read: () => Promise.resolve(''),
    };
    expect(await listUserThemes(dir, missing)).toEqual([]);
  });
});

describe('向基座要数据文件夹插件的清单', () => {
  let server: Server | null = null;
  afterEach(async () => {
    await new Promise<void>((resolve) => {
      if (server === null) resolve();
      else server.close(() => resolve());
    });
    server = null;
  });

  async function serve(status: number, body: string): Promise<{ port: number; tokens: string[] }> {
    const tokens: string[] = [];
    server = createServer((request, response) => {
      tokens.push(String(request.headers[TOKEN_HEADER.toLowerCase()] ?? ''));
      response.writeHead(status, { 'content-type': 'application/json' });
      response.end(body);
    });
    await new Promise<void>((resolve) => server?.listen(0, '127.0.0.1', resolve));
    return { port: (server.address() as AddressInfo).port, tokens };
  }

  it('带口令去问，清单长得对就交给界面', async () => {
    const list = [{ id: 'hello-panel', title: '你好面板', state: 'pending', dir: 'D:/插件' }];
    const { port, tokens } = await serve(200, JSON.stringify(list));
    expect(await getUserPlugins(port, 'secret-token')).toEqual(list);
    expect(tokens).toEqual(['secret-token']);
  });

  it('基座报错、给的格式不对都说清', async () => {
    const failing = await serve(503, '{}');
    await expect(getUserPlugins(failing.port, 't')).rejects.toThrow(
      '读数据文件夹里的插件失败：HTTP 503',
    );
    await new Promise<void>((resolve) => server?.close(() => resolve()));
    server = null;
    const wrong = await serve(200, JSON.stringify({ id: 'x' }));
    await expect(getUserPlugins(wrong.port, 't')).rejects.toThrow('基座给的插件清单格式不对');
  });
});
