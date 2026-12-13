import { describe, expect, it, vi } from 'vitest';
import { TOKEN_HEADER, type ButlerSecretPushRequest } from '@feng/contracts';
import { createButlerSecretPushClient } from './butler-secret-push';

const TEST_PLAINTEXT = 'unit-test-plain-1234';
const request: ButlerSecretPushRequest = {
  secretRef: 7,
  plaintext: TEST_PLAINTEXT,
  providerType: 'openai-compatible',
  nonce: 'nonce-1',
  expiresAt: 1000,
};

describe('GJ6b 外壳向基座推一次性明文', () => {
  it('带上令牌并把一次性请求送到基座路径', async () => {
    const calls: { url: string; init: RequestInit }[] = [];
    const push = createButlerSecretPushClient({
      fetch: ((url: string, init: RequestInit) => {
        calls.push({ url, init });
        return Promise.resolve({ ok: true } as Response);
      }) as typeof globalThis.fetch,
      timeoutMs: 100,
    });

    expect(await push(1234, 'token-1', request)).toEqual({ ok: true });
    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe('http://127.0.0.1:1234/butler/secret');
    expect(calls[0]?.init.method).toBe('POST');
    expect((calls[0]?.init.headers as Record<string, string>)[TOKEN_HEADER]).toBe('token-1');
    expect(calls[0]?.init.body).toContain(TEST_PLAINTEXT);
  });

  it('基座不可用时只回类别，不抛带明文的异常', async () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const push = createButlerSecretPushClient({
      fetch: () => Promise.reject(new Error(TEST_PLAINTEXT)),
      timeoutMs: 100,
    });
    expect(await push(1234, 'token-1', request)).toEqual({
      ok: false,
      reason: 'shell-unavailable',
    });
    expect(spy.mock.calls.join('\n')).not.toContain(TEST_PLAINTEXT);
    spy.mockRestore();
  });
});
