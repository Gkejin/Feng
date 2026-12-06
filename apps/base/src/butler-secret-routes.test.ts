import type { IncomingMessage, ServerResponse } from 'node:http';
import { describe, expect, it } from 'vitest';
import { TOKEN_HEADER, type ButlerSecretPushRequest } from '@feng/contracts';
import { createButlerSecretVault } from './butler-secret-vault';
import { handleButlerSecretRequest } from './butler-secret-routes';

const TOKEN = 'base-token';
const NONCE = 'nonce-0000000000000099';

function validPush(plaintext: string): ButlerSecretPushRequest {
  return {
    secretRef: 7,
    plaintext,
    providerType: 'openai-compatible',
    nonce: NONCE,
    expiresAt: 1000,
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

function requestOf(
  body: string,
  overrides: { token?: string; method?: string } = {},
): IncomingMessage {
  const socket = { remoteAddress: '127.0.0.1', localPort: 1234 };
  return {
    method: overrides.method ?? 'POST',
    headers: {
      host: '127.0.0.1:1234',
      [TOKEN_HEADER]: overrides.token ?? TOKEN,
    },
    socket,
    async *[Symbol.asyncIterator]() {
      await Promise.resolve();
      yield Buffer.from(body, 'utf8');
    },
  } as unknown as IncomingMessage;
}

async function dispatch(body: string) {
  const vault = createButlerSecretVault({ now: () => 100 });
  const capture = responseCapture();
  handleButlerSecretRequest(requestOf(body), capture.response, '/butler/secret', {
    vault,
    token: TOKEN,
  });
  await new Promise((resolve) => setImmediate(resolve));
  return capture;
}

describe('butler secret 请求体守卫', () => {
  it('请求体超 64KB 回 413 body-too-large', async () => {
    const body = JSON.stringify(validPush('x'.repeat(64 * 1024)));
    expect(Buffer.byteLength(body, 'utf8')).toBeGreaterThan(64 * 1024);
    const capture = await dispatch(body);
    expect(capture.status()).toBe(413);
    expect(JSON.parse(capture.text())).toMatchObject({ error: { code: 'body-too-large' } });
  });

  it.each([
    ['非法 JSON', 'not-json'],
    ['数组不是 JSON 对象', '[]'],
    ['null 不是 JSON 对象', 'null'],
  ])('%s 回 400 bad-request', async (_label, body) => {
    const capture = await dispatch(body);
    expect(capture.status()).toBe(400);
    expect(JSON.parse(capture.text())).toMatchObject({ error: { code: 'bad-request' } });
  });
});
