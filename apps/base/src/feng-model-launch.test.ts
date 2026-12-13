import type { Server } from 'node:http';
import { afterEach, describe, expect, it } from 'vitest';
import { FENG_MODEL_LAUNCH_PATH } from '@feng/contracts';
import { createFengModelLaunchStore } from './feng-model-launch';
import { startBaseServer, TOKEN_HEADER } from './http';

const TOKEN = 'b'.repeat(64);
const KEY = ['sk', 'ant', 'api03', 'x'.repeat(24)].join('-');
const LAUNCH = {
  api: 'anthropic-messages',
  baseUrl: 'https://api.anthropic.com',
  model: 'claude-sonnet-5-5',
  apiKey: KEY,
};
let server: Server | undefined;

afterEach(async () => {
  if (!server) return;
  await new Promise<void>((resolve, reject) => {
    server?.close((error) => (error ? reject(error) : resolve()));
  });
  server = undefined;
});

async function start() {
  const store = createFengModelLaunchStore();
  const started = await startBaseServer(TOKEN, undefined, undefined, undefined, undefined, {
    fengModelLaunch: store,
  });
  server = started.server;
  const url = `http://127.0.0.1:${started.port}${FENG_MODEL_LAUNCH_PATH}`;
  const call = (method: string, body?: unknown, token = TOKEN) =>
    fetch(url, {
      method,
      headers: { [TOKEN_HEADER]: token, 'content-type': 'application/json' },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  return { store, call };
}

describe('风成员的模型启动配置', () => {
  it('PUT 存进内存，DELETE 清掉，回复里从不带密钥', async () => {
    const { store, call } = await start();
    const saved = await call('PUT', LAUNCH);
    expect(saved.status).toBe(200);
    expect(await saved.text()).not.toContain(KEY);
    expect(store.get()).toEqual(LAUNCH);

    const cleared = await call('DELETE');
    expect(cleared.status).toBe(200);
    expect(store.get()).toBeNull();
  });

  it('免密空密钥配置照常存进内存，回复不带密钥', async () => {
    const { store, call } = await start();
    const keyless = { ...LAUNCH, apiKey: '' };
    const saved = await call('PUT', keyless);
    expect(saved.status).toBe(200);
    expect(store.get()).toEqual(keyless);
  });

  it('格式不对拒收并保留原来那份；别的方法回 405；令牌不对进不来', async () => {
    const { store, call } = await start();
    await call('PUT', LAUNCH);
    const bad = await call('PUT', { ...LAUNCH, api: 'grpc' });
    expect(bad.status).toBe(400);
    expect(store.get()).toEqual(LAUNCH);

    expect((await call('GET')).status).toBe(405);
    expect((await call('DELETE', undefined, 'c'.repeat(64))).status).toBe(401);
    expect(store.get()).toEqual(LAUNCH);
  });
});

describe('风的两个用处各存一份', () => {
  it('?role=butler 存管家那一位，和风这个成员那一位互不覆盖；认不出的位拒收', async () => {
    const { store } = await start();
    const port = (server?.address() as { port: number }).port;
    const put = (role: string, body: unknown) =>
      fetch(`http://127.0.0.1:${port}${FENG_MODEL_LAUNCH_PATH}?role=${role}`, {
        method: 'PUT',
        headers: { [TOKEN_HEADER]: TOKEN, 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
    expect((await put('feng', LAUNCH)).status).toBe(200);
    expect((await put('butler', { ...LAUNCH, model: 'claude-haiku-5-5' })).status).toBe(200);
    expect(store.get('feng')?.model).toBe('claude-sonnet-5-5');
    expect(store.get('butler')?.model).toBe('claude-haiku-5-5');
    expect(store.get()?.model).toBe('claude-sonnet-5-5');
    expect((await put('codex', LAUNCH)).status).toBe(400);
  });
});
