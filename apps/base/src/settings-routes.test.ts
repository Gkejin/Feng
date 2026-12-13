import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { request as httpRequest } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { WebSocket, type WebSocketServer } from 'ws';
import { TOKEN_HEADER, type SettingsView } from '@feng/contracts';
import { startBaseServer, type SettingsRouteOptions } from './http';
import { MAX_BODY_BYTES } from './request-guard';
import { openStore } from '../../../packages/store/src/db';
import { createSettingsService } from '../../../packages/store/src/settings';
import { attachWebSocket, broadcastSettingsChange } from './ws';
import { createRateLimiter } from './rate-limit';

const TOKEN = 'unit-test-token';
const migrationsDir = fileURLToPath(
  new URL('../../../packages/store/migrations/', import.meta.url),
);
const temporaryDirs: string[] = [];
const temporaryStores: ReturnType<typeof openStore>[] = [];

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'settings-routes-'));
  temporaryDirs.push(dir);
  return dir;
}

function harness(): SettingsRouteOptions {
  const dir = tempDir();
  const store = openStore(join(dir, 'settings.db'), migrationsDir);
  temporaryStores.push(store);
  return { settings: createSettingsService(store), snapshotDir: join(dir, 'snapshots') };
}

async function start(routes: SettingsRouteOptions) {
  let webSocket: WebSocketServer | null = null;
  const started = await startBaseServer(TOKEN, undefined, undefined, {
    ...routes,
    onChange: (view, requestId) => {
      if (webSocket !== null) {
        broadcastSettingsChange(webSocket, view, requestId);
      }
      return routes.onChange?.(view, requestId);
    },
  });
  webSocket = attachWebSocket(started.server, TOKEN);
  return started;
}

function headers(extra: Record<string, string> = {}): Record<string, string> {
  return { [TOKEN_HEADER]: TOKEN, 'content-type': 'application/json', ...extra };
}

afterEach(() => {
  for (const store of temporaryStores.splice(0)) {
    store.close();
  }
  for (const dir of temporaryDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe('设置 HTTP 接口', () => {
  it('没有口令一律 401', async () => {
    const started = await start(harness());
    try {
      const response = await fetch(`http://127.0.0.1:${started.port}/settings`);
      expect(response.status).toBe(401);
    } finally {
      started.server.close();
    }
  });

  it('GET 读回设置视图，PATCH 只改白名单内的键', async () => {
    const started = await start(harness());
    const base = `http://127.0.0.1:${started.port}`;
    try {
      const before = (await (
        await fetch(`${base}/settings`, { headers: headers() })
      ).json()) as SettingsView;
      expect(before.values['theme']).toBe('system');

      const patched = await fetch(`${base}/settings`, {
        method: 'PATCH',
        headers: headers(),
        body: JSON.stringify({ theme: 'dark', nope: 1 }),
      });
      expect(patched.status).toBe(200);
      const result = (await patched.json()) as { view: SettingsView; rejected: unknown[] };
      expect(result.view.values['theme']).toBe('dark');
      expect(result.rejected).toHaveLength(1);

      const after = (await (
        await fetch(`${base}/settings`, { headers: headers() })
      ).json()) as SettingsView;
      expect(after.values['theme']).toBe('dark');
    } finally {
      started.server.close();
    }
  });

  it('思考程度默认自动，认八档，坏值只拦那一项', async () => {
    const started = await start(harness());
    const base = `http://127.0.0.1:${started.port}`;
    try {
      const before = (await (
        await fetch(`${base}/settings`, { headers: headers() })
      ).json()) as SettingsView;
      expect(before.values['feng.thinkingLevel']).toBe('auto');

      const patched = await fetch(`${base}/settings`, {
        method: 'PATCH',
        headers: headers(),
        body: JSON.stringify({ 'feng.thinkingLevel': 'high' }),
      });
      expect(patched.status).toBe(200);
      const result = (await patched.json()) as { view: SettingsView };
      expect(result.view.values['feng.thinkingLevel']).toBe('high');

      const bad = await fetch(`${base}/settings`, {
        method: 'PATCH',
        headers: headers(),
        body: JSON.stringify({ 'feng.thinkingLevel': '认真' }),
      });
      expect(bad.status).toBe(200);
      const badResult = (await bad.json()) as { view: SettingsView; rejected: unknown[] };
      expect(badResult.rejected).toHaveLength(1);
      expect(badResult.view.values['feng.thinkingLevel']).toBe('high');
    } finally {
      started.server.close();
    }
  });

  it('请求体过大直接 413', async () => {
    const started = await start(harness());
    try {
      const response = await fetch(`http://127.0.0.1:${started.port}/settings`, {
        method: 'PATCH',
        headers: headers(),
        body: JSON.stringify({ theme: 'dark'.repeat(40000) }),
      });
      expect(response.status).toBe(413);
    } finally {
      started.server.close();
    }
  });

  it('请求体多 1 字节回 413，畸形 JSON 回 400', async () => {
    const started = await start(harness());
    const base = `http://127.0.0.1:${started.port}`;
    const oversized = 'x'.repeat(MAX_BODY_BYTES + 1);
    try {
      const patched = await fetch(`${base}/settings`, {
        method: 'PATCH',
        headers: headers(),
        body: oversized,
      });
      expect(patched.status).toBe(413);
      expect(((await patched.json()) as { error: { code: string } }).error.code).toBe(
        'body-too-large',
      );

      const restored = await fetch(`${base}/settings/restore`, {
        method: 'POST',
        headers: headers(),
        body: oversized,
      });
      expect(restored.status).toBe(413);

      const malformed = await fetch(`${base}/settings`, {
        method: 'PATCH',
        headers: headers(),
        body: '{"theme":',
      });
      expect(malformed.status).toBe(400);
      expect(((await malformed.json()) as { error: { code: string } }).error.code).toBe(
        'bad-request',
      );
    } finally {
      started.server.close();
    }
  });

  it('恢复默认前先落快照文件，且能从快照还原', async () => {
    const started = await start(harness());
    const base = `http://127.0.0.1:${started.port}`;
    try {
      await fetch(`${base}/settings`, {
        method: 'PATCH',
        headers: headers(),
        body: JSON.stringify({ theme: 'dark' }),
      });
      const restored = (await (
        await fetch(`${base}/settings/restore`, { method: 'POST', headers: headers() })
      ).json()) as { snapshotPath: string; view: SettingsView };
      expect(restored.view.values['theme']).toBe('system');
      expect(restored.snapshotPath).toContain('settings-snapshot-');
      expect(readFileSync(restored.snapshotPath, 'utf8')).toContain('"theme"');

      await fetch(`${base}/settings/restore`, {
        method: 'POST',
        headers: headers(),
        body: JSON.stringify({ from: restored.snapshotPath }),
      });
      const view = (await (
        await fetch(`${base}/settings`, { headers: headers() })
      ).json()) as SettingsView;
      expect(view.values['theme']).toBe('dark');
    } finally {
      started.server.close();
    }
  });

  it('单项与分组恢复各自先落快照，只恢复目标范围', async () => {
    const started = await start(harness());
    const base = `http://127.0.0.1:${started.port}`;
    try {
      await fetch(`${base}/settings`, {
        method: 'PATCH',
        headers: headers(),
        body: JSON.stringify({
          theme: 'dark',
          'reading.fontSize': 150,
          'notify.sound': false,
        }),
      });

      const keyRestore = (await (
        await fetch(`${base}/settings/restore`, {
          method: 'POST',
          headers: headers(),
          body: JSON.stringify({ scope: 'key', key: 'theme' }),
        })
      ).json()) as { snapshotPath: string; view: SettingsView };
      expect(keyRestore.view.values['theme']).toBe('system');
      expect(keyRestore.view.values['reading.fontSize']).toBe(150);
      expect(readFileSync(keyRestore.snapshotPath, 'utf8')).toContain('"reading.fontSize":150');

      const groupRestore = (await (
        await fetch(`${base}/settings/restore`, {
          method: 'POST',
          headers: headers(),
          body: JSON.stringify({ scope: 'group', group: '外观' }),
        })
      ).json()) as { snapshotPath: string; view: SettingsView };
      expect(groupRestore.view.values['reading.maxWidth']).toBe(680);
      expect(groupRestore.view.values['notify.sound']).toBe(false);
      expect(readFileSync(groupRestore.snapshotPath, 'utf8')).toContain('"reading.fontSize":150');

      const bad = await fetch(`${base}/settings/restore`, {
        method: 'POST',
        headers: headers(),
        body: JSON.stringify({ scope: 'key', key: 'nope' }),
      });
      expect(bad.status).toBe(400);
    } finally {
      started.server.close();
    }
  });

  it('恢复快照时把跳过的键回给界面', async () => {
    const started = await start(harness());
    const base = `http://127.0.0.1:${started.port}`;
    try {
      const first = (await (
        await fetch(`${base}/settings/restore`, { method: 'POST', headers: headers() })
      ).json()) as { snapshotPath: string };
      // 往快照里塞一个非法值，恢复时这一项会被跳过。
      const payload = JSON.parse(readFileSync(first.snapshotPath, 'utf8')) as Record<
        string,
        unknown
      >;
      payload['theme'] = '不存在的主题';
      writeFileSync(first.snapshotPath, JSON.stringify(payload), 'utf8');

      const restored = (await (
        await fetch(`${base}/settings/restore`, {
          method: 'POST',
          headers: headers(),
          body: JSON.stringify({ from: first.snapshotPath }),
        })
      ).json()) as { skipped: { key: string }[] };
      expect(restored.skipped.some((item) => item.key === 'theme')).toBe(true);
    } finally {
      started.server.close();
    }
  });

  it('恢复不存在的快照时响应不含路径', async () => {
    const started = await start(harness());
    const base = `http://127.0.0.1:${started.port}`;
    try {
      const first = (await (
        await fetch(`${base}/settings/restore`, { method: 'POST', headers: headers() })
      ).json()) as { snapshotPath: string };
      rmSync(first.snapshotPath, { force: true });

      const response = await fetch(`${base}/settings/restore`, {
        method: 'POST',
        headers: headers(),
        body: JSON.stringify({ from: first.snapshotPath }),
      });
      expect(response.status).toBe(400);
      const text = await response.text();
      expect(text).not.toContain(first.snapshotPath);
      expect((JSON.parse(text) as { error: { code: string } }).error.code).toBe('restore-failed');
    } finally {
      started.server.close();
    }
  });

  it('快照路径不在产物目录内就拒绝', async () => {
    const started = await start(harness());
    try {
      const response = await fetch(`http://127.0.0.1:${started.port}/settings/restore`, {
        method: 'POST',
        headers: headers(),
        body: JSON.stringify({ from: join(tempDir(), '..', 'outside.json') }),
      });
      expect(response.status).toBe(400);
    } finally {
      started.server.close();
    }
  });

  it('PATCH 经 WS 广播 settings/changed，带回 requestId', async () => {
    const started = await start(harness());
    const socket = new WebSocket(`ws://127.0.0.1:${started.port}/events`, {
      headers: { [TOKEN_HEADER]: TOKEN },
    });
    try {
      await new Promise<void>((resolve) => socket.once('open', resolve));
      const message = new Promise<{
        type: string;
        requestId: string | null;
        view: SettingsView;
      }>((resolve) => {
        socket.once('message', (data: Buffer | string) => {
          resolve(
            JSON.parse(data.toString()) as {
              type: string;
              requestId: string | null;
              view: SettingsView;
            },
          );
        });
      });
      await fetch(`http://127.0.0.1:${started.port}/settings`, {
        method: 'PATCH',
        headers: headers(),
        body: JSON.stringify({ theme: 'dark', requestId: 'req-1' }),
      });
      const received = await message;
      expect(received.type).toBe('settings/changed');
      expect(received.requestId).toBe('req-1');
      expect(received.view.values['theme']).toBe('dark');
    } finally {
      socket.close();
      started.server.close();
    }
  });

  it('PATCH 全部被拒时不广播 settings/changed', async () => {
    let changeCount = 0;
    const started = await start({
      ...harness(),
      onChange: () => {
        changeCount += 1;
      },
    });
    try {
      const patched = await fetch(`http://127.0.0.1:${started.port}/settings`, {
        method: 'PATCH',
        headers: headers(),
        body: JSON.stringify({ theme: '暖灰' }),
      });
      expect(patched.status).toBe(200);
      const result = (await patched.json()) as { applied: unknown[]; rejected: unknown[] };
      expect(result.applied).toHaveLength(0);
      expect(result.rejected).toHaveLength(1);
      expect(changeCount).toBe(0);
    } finally {
      started.server.close();
    }
  });

  it('PATCH 部分改成时只广播一次 settings/changed', async () => {
    let changeCount = 0;
    const started = await start({
      ...harness(),
      onChange: () => {
        changeCount += 1;
      },
    });
    try {
      const patched = await fetch(`http://127.0.0.1:${started.port}/settings`, {
        method: 'PATCH',
        headers: headers(),
        body: JSON.stringify({ theme: 'dark', nope: 1 }),
      });
      expect(patched.status).toBe(200);
      const result = (await patched.json()) as { applied: unknown[]; rejected: unknown[] };
      expect(result.applied).toHaveLength(1);
      expect(result.rejected).toHaveLength(1);
      expect(changeCount).toBe(1);
    } finally {
      started.server.close();
    }
  });

  it('PATCH 返回时这一轮装卸已经做完', async () => {
    let release = (): void => undefined;
    let entered = (): void => undefined;
    const onChangeEntered = new Promise<void>((resolve) => {
      entered = resolve;
    });
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let finished = false;
    const started = await start({
      ...harness(),
      onChange: () => {
        entered();
        // 模拟装卸：PATCH 必须等它做完才能回。
        return gate.then(() => {
          finished = true;
        });
      },
    });
    const base = `http://127.0.0.1:${started.port}`;
    try {
      const pending = fetch(`${base}/settings`, {
        method: 'PATCH',
        headers: headers(),
        body: JSON.stringify({ theme: 'dark' }),
      });
      await onChangeEntered;
      expect(finished).toBe(false);
      release();
      await pending;
      expect(finished).toBe(true);
    } finally {
      started.server.close();
    }
  });
});

describe('设置接口来源与限流', () => {
  it('Host 不是回环地址被拒', async () => {
    const started = await start(harness());
    try {
      // fetch 不允许自定义 Host，用 node:http 从应用外发一个 Host 不对的请求。
      const code = await new Promise<number>((resolve, reject) => {
        const req = httpRequest(
          {
            host: '127.0.0.1',
            port: started.port,
            path: '/settings',
            headers: { ...headers(), host: 'evil.example:1234' },
          },
          (response) => {
            response.resume();
            resolve(response.statusCode ?? 0);
          },
        );
        req.on('error', reject);
        req.end();
      });
      expect(code).toBe(403);
    } finally {
      started.server.close();
    }
  });

  it('Origin 不对被拒', async () => {
    const started = await start(harness());
    try {
      const response = await fetch(`http://127.0.0.1:${started.port}/settings`, {
        headers: { ...headers(), origin: 'https://evil.example' },
      });
      expect(response.status).toBe(403);
      expect(((await response.json()) as { error: { code: string } }).error.code).toBe(
        'bad-origin',
      );
    } finally {
      started.server.close();
    }
  });

  it('第 31 个请求回 429', async () => {
    const routes = {
      ...harness(),
      rateLimiter: createRateLimiter({ now: () => 1000 }),
    };
    const started = await start(routes);
    try {
      const statuses: number[] = [];
      for (let i = 0; i < 31; i += 1) {
        const response = await fetch(`http://127.0.0.1:${started.port}/settings`, {
          headers: headers(),
        });
        statuses.push(response.status);
      }
      expect(statuses.slice(0, 30).every((status) => status === 200)).toBe(true);
      expect(statuses[30]).toBe(429);
    } finally {
      started.server.close();
    }
  });
});
