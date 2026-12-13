import type { IncomingMessage, ServerResponse } from 'node:http';
import { describe, expect, it, vi } from 'vitest';
import { TOKEN_HEADER, type ButlerSecretPushRequest } from '@feng/contracts';
import { createButlerSecretVault } from './butler-secret-vault';
import { handleButlerSecretRequest } from './butler-secret-routes';

const TEST_PLAINTEXT = 'unit-test-plain-1234';
const TOKEN = 'base-token';
const NONCE_ONE = 'nonce-0000000000000001';
const NONCE_TWO = 'nonce-0000000000000002';
const NONCE_THREE = 'nonce-0000000000000003';
const BUTLER = 'butler';

function pushRequest(overrides: Partial<ButlerSecretPushRequest> = {}): ButlerSecretPushRequest {
  return {
    secretRef: 7,
    plaintext: TEST_PLAINTEXT,
    providerType: 'openai-compatible',
    nonce: NONCE_ONE,
    expiresAt: 1000,
    ...overrides,
  };
}

interface ResponseCapture {
  readonly response: ServerResponse;
  readonly status: () => number;
  readonly text: () => string;
}

function responseCapture(): ResponseCapture {
  let status = 0;
  let text = '';
  return {
    response: {
      writeHead: (code: number) => {
        status = code;
        return undefined as never;
      },
      end: (body?: string) => {
        text = typeof body === 'string' ? body : '';
        return undefined as never;
      },
    } as unknown as ServerResponse,
    status: () => status,
    text: () => text,
  };
}

function requestFor(
  body: unknown,
  overrides: { token?: string; method?: string; host?: string; origin?: string } = {},
): IncomingMessage {
  const socket = { remoteAddress: '127.0.0.1', localPort: 1234 };
  return {
    method: overrides.method ?? 'POST',
    headers: {
      host: overrides.host ?? '127.0.0.1:1234',
      ...(overrides.origin === undefined ? {} : { origin: overrides.origin }),
      [TOKEN_HEADER]: overrides.token ?? TOKEN,
    },
    socket,
    async *[Symbol.asyncIterator]() {
      await Promise.resolve();
      yield Buffer.from(JSON.stringify(body));
    },
  } as unknown as IncomingMessage;
}

async function route(body: unknown, now: () => number, token = TOKEN) {
  const vault = createButlerSecretVault({ now });
  const capture = responseCapture();
  handleButlerSecretRequest(requestFor(body, { token }), capture.response, '/butler/secret', {
    vault,
    token: TOKEN,
    now,
  });
  await new Promise((resolve) => setImmediate(resolve));
  return { vault, ...capture };
}

describe('GJ6b 基座一次性明文金库', () => {
  it('发布后管家能领一次，领完即焚', () => {
    const vault = createButlerSecretVault({ now: () => 100 });
    expect(vault.publish(pushRequest({ expiresAt: 1000 }), BUTLER)).toEqual({
      ok: true,
      secretRef: 7,
    });
    expect(vault.pendingCount()).toBe(1);
    expect(vault.take(NONCE_ONE, BUTLER)).toEqual({
      ok: true,
      plaintext: TEST_PLAINTEXT,
      providerType: 'openai-compatible',
    });
    expect(vault.take(NONCE_ONE, BUTLER)).toEqual({ ok: false, reason: 'nonce-invalid' });
    expect(vault.pendingCount()).toBe(0);
    expect(JSON.stringify(vault)).not.toContain(TEST_PLAINTEXT);
  });

  it('别的插件拿到 nonce 也取不到明文，也不消费条目', () => {
    const vault = createButlerSecretVault({ now: () => 100 });
    expect(vault.publish(pushRequest({ expiresAt: 1000 }), BUTLER)).toMatchObject({ ok: true });
    expect(vault.take(NONCE_ONE, 'evil-plugin')).toEqual({ ok: false, reason: 'nonce-invalid' });
    expect(vault.pendingCount()).toBe(1);
    expect(vault.take(NONCE_ONE, BUTLER)).toMatchObject({ ok: true });
  });

  it('过期项到点自动清掉，不等 publish/pendingCount 顺带扫', () => {
    vi.useFakeTimers();
    try {
      // now 固定在 100：若不靠定时器，条目此刻仍未过期，take 会成功。
      const vault = createButlerSecretVault({ now: () => 100 });
      vault.publish(pushRequest({ expiresAt: 500 }), BUTLER);
      expect(vault.pendingCount()).toBe(1);
      vi.advanceTimersByTime(400);
      expect(vault.take(NONCE_ONE, BUTLER)).toEqual({ ok: false, reason: 'nonce-invalid' });
    } finally {
      vi.useRealTimers();
    }
  });

  it('同一 nonce 再发布被拒，nonce 格式受限', () => {
    const vault = createButlerSecretVault({ now: () => 100 });
    expect(vault.publish(pushRequest({ expiresAt: 1000 }), BUTLER)).toEqual({
      ok: true,
      secretRef: 7,
    });
    expect(vault.publish(pushRequest({ expiresAt: 1000 }), BUTLER)).toEqual({
      ok: false,
      reason: 'duplicate-nonce',
    });
    expect(vault.pendingCount()).toBe(1);
    expect(vault.publish(pushRequest({ nonce: 'short', expiresAt: 1000 }), BUTLER)).toEqual({
      ok: false,
      reason: 'invalid-request',
    });
    expect(vault.publish(pushRequest({ nonce: 'x'.repeat(129), expiresAt: 1000 }), BUTLER)).toEqual(
      {
        ok: false,
        reason: 'invalid-request',
      },
    );
  });

  it('过期随机数被拒，不返回明文', () => {
    let now = 100;
    const vault = createButlerSecretVault({ now: () => now });
    vault.publish(pushRequest({ expiresAt: 500 }), BUTLER);
    now = 501;
    expect(vault.take(NONCE_ONE, BUTLER)).toEqual({ ok: false, reason: 'nonce-expired' });
    expect(vault.pendingCount()).toBe(0);
  });

  it('路由复用令牌与有效期校验，回包不带明文', async () => {
    const ok = await route(pushRequest({ expiresAt: 1000 }), () => 100);
    expect(ok.status()).toBe(200);
    expect(ok.text()).not.toContain(TEST_PLAINTEXT);
    expect(ok.vault.take(NONCE_ONE, BUTLER)).toMatchObject({ ok: true });

    const denied = await route(
      pushRequest({ nonce: NONCE_TWO, expiresAt: 1000 }),
      () => 100,
      'bad',
    );
    expect(denied.status()).toBe(401);
    expect(denied.text()).not.toContain(TEST_PLAINTEXT);

    const expired = await route(pushRequest({ nonce: NONCE_THREE, expiresAt: 90 }), () => 100);
    expect(expired.status()).toBe(400);
    expect(expired.text()).not.toContain(TEST_PLAINTEXT);
  });

  it('来源不对或方法不对都拒绝', async () => {
    const vault = createButlerSecretVault({ now: () => 100 });
    const badHost = responseCapture();
    handleButlerSecretRequest(
      requestFor(pushRequest({ expiresAt: 1000 }), { host: 'example.com:1234' }),
      badHost.response,
      '/butler/secret',
      { vault, token: TOKEN },
    );
    expect(badHost.status()).toBe(403);
    expect(badHost.text()).not.toContain(TEST_PLAINTEXT);

    const badMethod = responseCapture();
    handleButlerSecretRequest(
      requestFor(pushRequest({ expiresAt: 1000 }), { method: 'GET' }),
      badMethod.response,
      '/butler/secret',
      { vault, token: TOKEN },
    );
    await new Promise((resolve) => setImmediate(resolve));
    expect(badMethod.status()).toBe(405);
  });

  it('没有日志输出明文', async () => {
    const spy = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    await route(pushRequest({ expiresAt: 1000 }), () => 100);
    const output = [...spy.mock.calls, ...errorSpy.mock.calls]
      .map((call) => call.join(' '))
      .join('\n');
    expect(output).not.toContain(TEST_PLAINTEXT);
    spy.mockRestore();
    errorSpy.mockRestore();
  });
});
