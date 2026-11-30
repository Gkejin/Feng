import type { IncomingMessage, ServerResponse } from 'node:http';
import {
  BUTLER_SECRET_PUSH_PATH,
  BUTLER_SECRET_TTL_MS,
  parseButlerSecretPushRequest,
  TOKEN_HEADER,
} from '@feng/contracts';
import type { RateLimiter } from './rate-limit';
import { inspectRequestSource, readJsonObject } from './request-guard';
import type { ButlerSecretVault } from './butler-secret-vault';

export interface ButlerSecretRouteOptions {
  readonly vault: ButlerSecretVault;
  readonly token: string;
  readonly rateLimiter?: RateLimiter;
  readonly now?: () => number;
}

function sendJson(response: ServerResponse, status: number, payload: unknown): void {
  response.writeHead(status, { 'content-type': 'application/json; charset=utf-8' });
  response.end(JSON.stringify(payload));
}

function fail(response: ServerResponse, status: number, code: string, message: string): void {
  sendJson(response, status, { error: { code, message } });
}

/** 外壳推明文到基座的路由；来源、令牌、限流与设置接口完全同一套。 */
export function isButlerSecretPath(pathname: string): boolean {
  return pathname === BUTLER_SECRET_PUSH_PATH;
}

export function handleButlerSecretRequest(
  request: IncomingMessage,
  response: ServerResponse,
  pathname: string,
  options: ButlerSecretRouteOptions,
): void {
  if (!isButlerSecretPath(pathname)) {
    fail(response, 404, 'not-found', '没有这个接口');
    return;
  }
  const source = inspectRequestSource(request);
  if (source === 'bad-host') {
    fail(response, 403, 'bad-host', '请求不是从本机接口发来的');
    return;
  }
  if (source === 'bad-origin') {
    fail(response, 403, 'bad-origin', '页面来源不被允许');
    return;
  }
  const clientKey = request.socket.remoteAddress ?? 'unknown';
  if (options.rateLimiter !== undefined && !options.rateLimiter.allow(clientKey)) {
    fail(response, 429, 'rate-limited', '请求太频繁，稍后再试');
    return;
  }
  if (request.headers[TOKEN_HEADER] !== options.token) {
    fail(response, 401, 'unauthorized', '基座令牌不对');
    return;
  }
  if (request.method !== 'POST') {
    fail(response, 405, 'method-not-allowed', '一次性密钥接口只支持 POST');
    return;
  }
  void receive(request, response, options);
}

async function receive(
  request: IncomingMessage,
  response: ServerResponse,
  options: ButlerSecretRouteOptions,
): Promise<void> {
  const body = await readJsonObject(request);
  const parsed = body === null ? null : parseButlerSecretPushRequest(body);
  if (parsed === null) {
    fail(response, 400, 'bad-request', '一次性密钥请求格式不对');
    return;
  }
  const now = (options.now ?? (() => Date.now()))();
  if (parsed.expiresAt <= now || parsed.expiresAt > now + BUTLER_SECRET_TTL_MS) {
    fail(response, 400, 'bad-expiry', '一次性密钥已经过期或有效期太长');
    return;
  }
  const result = options.vault.publish(parsed);
  if (!result.ok) {
    fail(response, 400, result.reason, '一次性密钥没有存进基座内存');
    return;
  }
  sendJson(response, 200, { ok: true, secretRef: result.secretRef });
}
