import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer, type Server, type ServerResponse } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve as resolvePath } from 'node:path';
import { PassThrough } from 'node:stream';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { pipeFileStream, resolveStaticPath, serveStatic } from './static';

const ROOT = resolvePath('/srv/ui');
let fixtureRoot: string;
let server: Server | undefined;

beforeAll(async () => {
  fixtureRoot = await mkdtemp(join(tmpdir(), 'assistant-static-'));
  await writeFile(join(fixtureRoot, 'index.html'), '<h1>中文占位</h1>');
});

afterAll(async () => {
  await rm(fixtureRoot, { recursive: true, force: true });
});

afterEach(async () => {
  if (!server) {
    return;
  }
  await new Promise<void>((resolve, reject) => {
    server?.close((error) => (error ? reject(error) : resolve()));
  });
  server = undefined;
});

async function startFixtureServer(): Promise<number> {
  const created = createServer((request, response) => {
    void serveStatic(request, response, fixtureRoot);
  });
  await new Promise<void>((resolve, reject) => {
    created.once('error', reject);
    created.listen(0, '127.0.0.1', () => {
      created.off('error', reject);
      resolve();
    });
  });
  const address = created.address();
  if (address === null || typeof address === 'string') {
    throw new Error('测试服务监听地址不可用');
  }
  server = created;
  return address.port;
}

describe('resolveStaticPath', () => {
  it('根路径映射到 index.html', () => {
    expect(resolveStaticPath(ROOT, '/')).toBe(resolvePath(ROOT, 'index.html'));
  });

  it('普通资源映射到根目录内', () => {
    expect(resolveStaticPath(ROOT, '/assets/app.js')).toBe(resolvePath(ROOT, 'assets', 'app.js'));
  });

  it.each([
    '/../secret',
    '/%2e%2e/secret',
    '/..%2fsecret',
    'http://evil.example/index.html',
    '//evil.example/index.html',
    '/\\secret',
    '/%5csecret',
    '/%00secret',
  ])('危险路径返回 null：%s', (requestUrl) => {
    expect(resolveStaticPath(ROOT, requestUrl)).toBeNull();
  });
});

describe('serveStatic', () => {
  it('能取到 index.html', async () => {
    const port = await startFixtureServer();
    const response = await fetch(`http://127.0.0.1:${port}/`);
    expect(response.status).toBe(200);
    expect(await response.text()).toContain('中文占位');
  });

  it('缺失文件返回 404', async () => {
    const port = await startFixtureServer();
    const response = await fetch(`http://127.0.0.1:${port}/missing.html`);
    expect(response.status).toBe(404);
  });

  it('非 GET 返回 405', async () => {
    const port = await startFixtureServer();
    const response = await fetch(`http://127.0.0.1:${port}/`, { method: 'POST' });
    expect(response.status).toBe(405);
  });

  it('HEAD 请求返回 200 且无正文', async () => {
    const port = await startFixtureServer();
    const response = await fetch(`http://127.0.0.1:${port}/`, { method: 'HEAD' });
    expect(response.status).toBe(200);
    expect(await response.text()).toBe('');
  });
});

describe('pipeFileStream', () => {
  function fakeResponse(headersSent = false): {
    response: ServerResponse;
    writeHead: ReturnType<typeof vi.fn>;
    destroy: ReturnType<typeof vi.fn>;
  } {
    const writeHead = vi.fn();
    const destroy = vi.fn();
    const response = {
      headersSent,
      writableEnded: false,
      writeHead,
      destroy,
      end: vi.fn(),
      setHeader: vi.fn(),
      write: vi.fn(() => true),
      on: vi.fn(),
      once: vi.fn(),
      emit: vi.fn(),
    } as unknown as ServerResponse;
    return { response, writeHead, destroy };
  }

  it('头未发出时读取报错回 500', () => {
    const stream = new PassThrough();
    const { response, writeHead } = fakeResponse(false);
    pipeFileStream(stream, response, 'text/plain');
    stream.emit('error', new Error('EBADF'));
    expect(writeHead).toHaveBeenCalledWith(500);
  });

  it('头已发出时读取报错只销毁响应,不再写状态码', () => {
    const stream = new PassThrough();
    const { response, writeHead, destroy } = fakeResponse(true);
    pipeFileStream(stream, response, 'text/plain');
    stream.emit('error', new Error('EBADF'));
    expect(writeHead).not.toHaveBeenCalled();
    expect(destroy).toHaveBeenCalledTimes(1);
  });
});

describe('脚本类型', () => {
  let scriptRoot: string;

  beforeAll(async () => {
    scriptRoot = await mkdtemp(join(tmpdir(), 'assistant-mime-'));
    await writeFile(join(scriptRoot, 'panel.mjs'), 'export const panel = 1;');
    await writeFile(join(scriptRoot, 'panel.js'), 'export const panel = 1;');
  });

  afterAll(async () => {
    await rm(scriptRoot, { recursive: true, force: true });
  });

  it.each(['panel.mjs', 'panel.js'])(
    '%s 按 JavaScript 供出，浏览器才肯当模块执行',
    async (file) => {
      const created = createServer((request, response) => {
        void serveStatic(request, response, scriptRoot);
      });
      server = created;
      await new Promise<void>((resolve) => created.listen(0, '127.0.0.1', resolve));
      const address = created.address();
      if (address === null || typeof address === 'string') {
        throw new Error('测试服务监听地址不可用');
      }

      const response = await fetch(`http://127.0.0.1:${address.port}/${file}`);
      expect(response.headers.get('content-type')).toContain('text/javascript');
    },
  );
});
