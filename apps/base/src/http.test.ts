import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { Agent, request as httpRequest, type Server } from 'node:http';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  APP_CSP,
  AppError,
  BUTLER_SECRET_PUSH_PATH,
  FENG_MODEL_LAUNCH_PATH,
} from '@feng/contracts';
import {
  prepareForBaseShutdown,
  SHUTDOWN_PREPARE_EVENT,
  SHUTDOWN_RUNNING_EVENT,
  startBaseServer,
  TOKEN_HEADER,
} from './http';
import { createButlerSecretVault } from './butler-secret-vault';
import { createFengModelLaunchStore } from './feng-model-launch';
import { createConnectionRateLimiter } from './rate-limit';
import { MAX_BODY_BYTES, REQUEST_TIMEOUT_MS } from './request-guard';
import { BASE_VERSION } from './version';

const TOKEN = 'a'.repeat(64);
let server: Server | undefined;
let pluginsRoot: string | undefined;

afterEach(async () => {
  if (pluginsRoot !== undefined) {
    await rm(pluginsRoot, { recursive: true, force: true });
    pluginsRoot = undefined;
  }
  if (!server) {
    return;
  }
  await new Promise<void>((resolve, reject) => {
    server?.close((error) => (error ? reject(error) : resolve()));
  });
  server = undefined;
});

describe('CSP 响应头', () => {
  it('每个响应都带回完整的 CSP 指令', async () => {
    const started = await startBaseServer(TOKEN);
    server = started.server;
    const response = await fetch(`http://127.0.0.1:${started.port}/version`, {
      headers: { [TOKEN_HEADER]: TOKEN },
    });
    const csp = response.headers.get('content-security-policy') ?? '';
    for (const directive of [
      "default-src 'self'",
      "script-src 'self'",
      "style-src 'self'",
      "img-src 'self' data:",
      "object-src 'none'",
      "base-uri 'none'",
      "frame-ancestors 'none'",
      "form-action 'none'",
      "connect-src 'self'",
      'frame-src plugin:',
    ]) {
      expect(csp, `缺 ${directive}`).toContain(directive);
    }
    expect(csp).toBe(APP_CSP);
  });
});

describe('基座 HTTP 接口', () => {
  it('无口令返回 401', async () => {
    const started = await startBaseServer(TOKEN);
    server = started.server;
    const response = await fetch(`http://127.0.0.1:${started.port}/version`);
    expect(response.status).toBe(401);
  });

  it('401 回 JSON 体和 content-type，和 403、429 一致', async () => {
    const started = await startBaseServer(TOKEN);
    server = started.server;
    const response = await fetch(`http://127.0.0.1:${started.port}/version`);
    expect(response.status).toBe(401);
    expect(response.headers.get('content-type')).toContain('application/json');
    expect(await response.json()).toEqual({ error: { code: 'unauthorized' } });
  });

  it('口令错误返回 401', async () => {
    const started = await startBaseServer(TOKEN);
    server = started.server;
    const response = await fetch(`http://127.0.0.1:${started.port}/version`, {
      headers: { [TOKEN_HEADER]: 'wrong' },
    });
    expect(response.status).toBe(401);
  });

  it('口令长度不同、长度相同内容不同都返回 401', async () => {
    const started = await startBaseServer(TOKEN);
    server = started.server;
    const shorter = await fetch(`http://127.0.0.1:${started.port}/version`, {
      headers: { [TOKEN_HEADER]: TOKEN.slice(0, TOKEN.length - 1) },
    });
    expect(shorter.status).toBe(401);
    const otherContent = await fetch(`http://127.0.0.1:${started.port}/version`, {
      headers: { [TOKEN_HEADER]: `${TOKEN.slice(0, -1)}b` },
    });
    expect(otherContent.status).toBe(401);
  });

  it('令牌对时 POST /shutdown 先回 202，再调关停回调', async () => {
    const onShutdown = vi.fn(() => Promise.resolve());
    const started = await startBaseServer(TOKEN, undefined, undefined, undefined, undefined, {
      onShutdown,
    });
    server = started.server;
    const response = await fetch(`http://127.0.0.1:${started.port}/shutdown`, {
      method: 'POST',
      headers: { [TOKEN_HEADER]: TOKEN },
    });
    expect(response.status).toBe(202);
    await vi.waitFor(() => expect(onShutdown).toHaveBeenCalledTimes(1));
  });

  it('POST /shutdown 令牌不对回 401，且不调关停回调', async () => {
    const onShutdown = vi.fn(() => Promise.resolve());
    const started = await startBaseServer(TOKEN, undefined, undefined, undefined, undefined, {
      onShutdown,
    });
    server = started.server;
    const response = await fetch(`http://127.0.0.1:${started.port}/shutdown`, {
      method: 'POST',
      headers: { [TOKEN_HEADER]: 'wrong' },
    });
    expect(response.status).toBe(401);
    expect(onShutdown).not.toHaveBeenCalled();
  });

  it('准备关停要令牌，广播后回在跑的派活会话数', async () => {
    const started = await startBaseServer(TOKEN);
    server = started.server;
    const onPrepare = (payload: { requestId: string }): void => {
      // process.emit 的类型只认内置信号名，自定义事件照 http.ts 里的写法收窄一次。
      (process.emit as (event: string, payload: unknown) => boolean)(SHUTDOWN_RUNNING_EVENT, {
        requestId: payload.requestId,
        count: 2,
      });
    };
    process.on(SHUTDOWN_PREPARE_EVENT, onPrepare);
    try {
      const response = await fetch(`http://127.0.0.1:${started.port}/shutdown/prepare`, {
        method: 'POST',
        headers: { [TOKEN_HEADER]: TOKEN },
      });
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({ runningSessions: 2 });
    } finally {
      process.removeListener(SHUTDOWN_PREPARE_EVENT, onPrepare);
    }
  });

  it('插件延迟 200ms 回帧时 prepareForBaseShutdown 等到帧再算数', async () => {
    const onPrepare = (payload: { requestId: string }): void => {
      // 模拟插件回得慢：在 200ms 后才回这一帧，超过原 150ms 的短上限，旧逻辑会把它当 0 丢掉。
      setTimeout(() => {
        (process.emit as (event: string, payload: unknown) => boolean)(SHUTDOWN_RUNNING_EVENT, {
          requestId: payload.requestId,
          count: 2,
        });
      }, 200);
    };
    process.on(SHUTDOWN_PREPARE_EVENT, onPrepare);
    try {
      const count = await prepareForBaseShutdown();
      expect(count).toBe(2);
    } finally {
      process.removeListener(SHUTDOWN_PREPARE_EVENT, onPrepare);
    }
  });

  it('没人听准备关停事件时立即返回 0，不等回帧上限', async () => {
    const start = Date.now();
    // 传一个很大的上限：没人听时不该等它，撤掉修复就会一直等到这个上限才返回。
    const count = await prepareForBaseShutdown(10_000);
    expect(count).toBe(0);
    expect(Date.now() - start).toBeLessThan(300);
  });

  it('准备关停没令牌返回 401', async () => {
    const started = await startBaseServer(TOKEN);
    server = started.server;
    const response = await fetch(`http://127.0.0.1:${started.port}/shutdown/prepare`, {
      method: 'POST',
    });
    expect(response.status).toBe(401);
  });

  it('非回环对端调 POST /shutdown/prepare 被拒', async () => {
    const started = await startBaseServer(TOKEN);
    server = started.server;
    server.on('connection', (socket) => {
      Object.defineProperty(socket, 'remoteAddress', { value: '192.168.1.10' });
    });
    const response = await fetch(`http://127.0.0.1:${started.port}/shutdown/prepare`, {
      method: 'POST',
      headers: { [TOKEN_HEADER]: TOKEN },
    });
    expect(response.status).toBe(403);
    expect(((await response.json()) as { error: { code: string } }).error.code).toBe('bad-host');
  });

  it('口令正确返回版本号', async () => {
    const started = await startBaseServer(TOKEN);
    server = started.server;
    const response = await fetch(`http://127.0.0.1:${started.port}/version`, {
      headers: { [TOKEN_HEADER]: TOKEN },
    });
    expect(response.status).toBe(200);
    expect(await response.text()).toBe(JSON.stringify({ version: BASE_VERSION }));
  });

  it('只监听 127.0.0.1', async () => {
    const started = await startBaseServer(TOKEN);
    server = started.server;
    expect(started.address).toBe('127.0.0.1');
  });

  it('其他路径返回 404', async () => {
    const started = await startBaseServer(TOKEN);
    server = started.server;
    const response = await fetch(`http://127.0.0.1:${started.port}/unknown`, {
      headers: { [TOKEN_HEADER]: TOKEN },
    });
    expect(response.status).toBe(404);
  });

  it('模型启动配置请求体超过上限回 413，畸形 JSON 回 400', async () => {
    const store = createFengModelLaunchStore();
    const started = await startBaseServer(TOKEN, undefined, undefined, undefined, undefined, {
      fengModelLaunch: store,
    });
    server = started.server;
    const url = `http://127.0.0.1:${started.port}${FENG_MODEL_LAUNCH_PATH}`;
    const oversized = 'x'.repeat(MAX_BODY_BYTES + 1);
    const tooLarge = await fetch(url, {
      method: 'PUT',
      headers: { [TOKEN_HEADER]: TOKEN, 'content-type': 'application/json' },
      body: oversized,
    });
    expect(tooLarge.status).toBe(413);
    expect(((await tooLarge.json()) as { error: { code: string } }).error.code).toBe(
      'body-too-large',
    );
    expect(store.get()).toBeNull();

    const malformed = await fetch(url, {
      method: 'PUT',
      headers: { [TOKEN_HEADER]: TOKEN, 'content-type': 'application/json' },
      body: '{"api":',
    });
    expect(malformed.status).toBe(400);
    expect(store.get()).toBeNull();
  });

  it('管家密钥推送同一来源第 31 次回 429', async () => {
    const started = await startBaseServer(TOKEN, undefined, undefined, undefined, undefined, {
      butlerSecretVault: createButlerSecretVault(),
      // 顶层限流放宽，确保 429 来自管家密钥路由自己的限流。
      rateLimiter: createConnectionRateLimiter({ ratePerSecond: 1000 }),
    });
    server = started.server;
    const statuses: number[] = [];
    let lastBody: unknown;
    for (let index = 0; index < 31; index += 1) {
      const response = await fetch(`http://127.0.0.1:${started.port}${BUTLER_SECRET_PUSH_PATH}`, {
        method: 'POST',
        headers: { [TOKEN_HEADER]: TOKEN },
      });
      statuses.push(response.status);
      if (index === 30) {
        lastBody = await response.json();
      }
    }
    expect(statuses.slice(0, 30).every((status) => status === 400)).toBe(true);
    expect(statuses[30]).toBe(429);
    expect(lastBody).toMatchObject({
      error: { code: 'rate-limited', message: '请求太频繁，稍后再试' },
    });
  });
});

describe('插件清单与客户端脚本接口', () => {
  const manifest = {
    id: 'sample-panel',
    title: '示例面板',
    server: 'dist/server/index.js',
    client: 'dist/client/index.js',
    provides: ['samplePanel'],
    requires: [],
    slots: ['sidebar'],
    permissions: [],
  };

  async function startWithPlugins(): Promise<number> {
    pluginsRoot = await mkdtemp(join(tmpdir(), 'assistant-plugins-http-'));
    const clientDir = join(pluginsRoot, 'sample-panel', 'dist', 'client');
    await mkdir(clientDir, { recursive: true });
    await writeFile(
      join(clientDir, 'index.js'),
      'export const panel = { text: "示例面板已就绪" };\n',
    );
    const started = await startBaseServer(TOKEN, undefined, {
      dir: pluginsRoot,
      list: () => [manifest],
    });
    server = started.server;
    return started.port;
  }

  it('GET /plugins 返回已加载插件的客户端入口', async () => {
    const port = await startWithPlugins();
    const response = await fetch(`http://127.0.0.1:${port}/plugins`, {
      headers: { [TOKEN_HEADER]: TOKEN },
    });
    expect(response.status).toBe(200);
    expect(JSON.parse(await response.text()) as unknown).toEqual([
      {
        pluginId: 'sample-panel',
        title: '示例面板',
        url: '/plugins/sample-panel/client/index.js',
      },
    ]);
  });

  it('客户端脚本能取到，越界路径拒绝', async () => {
    const port = await startWithPlugins();
    const ok = await fetch(`http://127.0.0.1:${port}/plugins/sample-panel/client/index.js`, {
      headers: { [TOKEN_HEADER]: TOKEN },
    });
    expect(ok.status).toBe(200);
    expect(await ok.text()).toContain('示例面板已就绪');

    const bad = await fetch(`http://127.0.0.1:${port}/plugins/sample-panel/server/index.js`, {
      headers: { [TOKEN_HEADER]: TOKEN },
    });
    expect(bad.status).toBe(400);
  });
});

function rawStatus(
  port: number,
  headers: Record<string, string>,
  options: { method?: string; body?: string; agent?: Agent } = {},
): Promise<number> {
  return new Promise<number>((resolve, reject) => {
    const request = httpRequest(
      {
        host: '127.0.0.1',
        port,
        path: '/version',
        method: options.method ?? 'GET',
        agent: options.agent,
        headers,
      },
      (response) => {
        response.resume();
        response.on('end', () => resolve(response.statusCode ?? 0));
      },
    );
    request.on('error', reject);
    request.end(options.body);
  });
}

describe('请求来源与限流（第 21 步）', () => {
  it('Origin 不是 app://local 被拒，回 403 bad-origin', async () => {
    const started = await startBaseServer(TOKEN);
    server = started.server;
    const response = await fetch(`http://127.0.0.1:${started.port}/version`, {
      headers: { [TOKEN_HEADER]: TOKEN, origin: 'https://evil.example' },
    });
    expect(response.status).toBe(403);
    expect(((await response.json()) as { error: { code: string } }).error.code).toBe('bad-origin');
  });

  it('Origin 是 app://local 时放行', async () => {
    const started = await startBaseServer(TOKEN);
    server = started.server;
    const response = await fetch(`http://127.0.0.1:${started.port}/version`, {
      headers: { [TOKEN_HEADER]: TOKEN, origin: 'app://local' },
    });
    expect(response.status).toBe(200);
  });

  it('Host 不是 127.0.0.1 被拒，回 403 bad-host', async () => {
    const started = await startBaseServer(TOKEN);
    server = started.server;
    const status = await rawStatus(started.port, {
      host: 'evil.example:1234',
      [TOKEN_HEADER]: TOKEN,
    });
    expect(status).toBe(403);
  });

  it('Host 端口和实际监听端口不一致被拒', async () => {
    const started = await startBaseServer(TOKEN);
    server = started.server;
    const status = await rawStatus(started.port, {
      host: `127.0.0.1:${started.port + 1}`,
      [TOKEN_HEADER]: TOKEN,
    });
    expect(status).toBe(403);
  });

  it('同一条连接上第 31 个请求回 429', async () => {
    const started = await startBaseServer(TOKEN);
    server = started.server;
    const agent = new Agent({ keepAlive: true, maxSockets: 1 });
    try {
      const statuses: number[] = [];
      for (let index = 0; index < 31; index += 1) {
        statuses.push(await rawStatus(started.port, { [TOKEN_HEADER]: TOKEN }, { agent }));
      }
      expect(statuses.slice(0, 30).every((status) => status === 200)).toBe(true);
      expect(statuses[30]).toBe(429);
    } finally {
      agent.destroy();
    }
  });

  it('单个请求的超时是 10 秒', async () => {
    const started = await startBaseServer(TOKEN);
    server = started.server;
    expect(REQUEST_TIMEOUT_MS).toBe(10_000);
    expect(started.server.requestTimeout).toBe(REQUEST_TIMEOUT_MS);
    expect(started.server.headersTimeout).toBe(REQUEST_TIMEOUT_MS);
  });
});

describe('监听强制回环（第 22 步）', () => {
  it('传非回环地址直接抛 AppError，一个端口都不开', async () => {
    for (const listenAddress of ['0.0.0.0', '::', '192.168.1.10', 'localhost']) {
      await expect(
        startBaseServer(TOKEN, undefined, undefined, undefined, undefined, { listenAddress }),
      ).rejects.toThrow(AppError);
      await expect(
        startBaseServer(TOKEN, undefined, undefined, undefined, undefined, { listenAddress }),
      ).rejects.toMatchObject({ code: 'base-listen-not-loopback' });
    }
  });

  it('127.0.0.1 被接受，监听地址只有回环', async () => {
    const started = await startBaseServer(TOKEN, undefined, undefined, undefined, undefined, {
      listenAddress: '127.0.0.1',
    });
    server = started.server;
    expect(started.address).toBe('127.0.0.1');
  });
});
