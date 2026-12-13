import type { IncomingMessage } from 'node:http';
import { AppError } from '@feng/contracts';

/** 本机接口只认回环：监听地址与请求来源都按这一条判，不靠防火墙规则兜。 */
export const LOOPBACK_HOST = '127.0.0.1';
/** 窗口壳里页面的来源：Origin 要么空，要么是它。 */
export const APP_ORIGIN = 'app://local';
/** 每个连接每秒最多这么多个请求，超了回 429。 */
export const RATE_LIMIT_PER_SECOND = 30;
/** 请求体上限，超了回 413。 */
export const MAX_BODY_BYTES = 64 * 1024;
/** readJsonObject 遇到请求体超过上限时返回的取值；null 只表示格式不对。 */
export const BODY_TOO_LARGE = 'body-too-large';
/** 单条 WS 消息上限，超了按协议断开。 */
export const MAX_WS_PAYLOAD_BYTES = 64 * 1024;
/** 单个请求最多等这么久，超时就不再等它。 */
export const REQUEST_TIMEOUT_MS = 10_000;

export type SourceFailure = 'bad-host' | 'bad-origin';

/**
 * 监听地址只允许 127.0.0.1：传别的地址直接抛 AppError，进程起不来也不会在公网上开门。
 * 返回校验过的地址，调用方直接拿它 listen。
 */
export function assertLoopbackAddress(address: string, code: string, what: string): string {
  if (!isLoopbackAddress(address)) {
    throw new AppError(code, `${what}只能绑 ${LOOPBACK_HOST}，收到「${address}」`);
  }
  return address;
}

export function isLoopbackAddress(address: string): boolean {
  return address === LOOPBACK_HOST;
}

/**
 * 每个请求都查来源：Host 必须是 127.0.0.1 且端口是本连接实际监听端口，Origin 为空或 app://local。
 * 端口比对用 socket.localPort，挡住把 Host 改成别的端口绕过的情况。
 */
export function inspectRequestSource(request: IncomingMessage): SourceFailure | null {
  const host = request.headers.host;
  if (typeof host !== 'string') {
    return 'bad-host';
  }
  const separator = host.lastIndexOf(':');
  if (separator <= 0) {
    return 'bad-host';
  }
  const hostName = host.slice(0, separator);
  const port = host.slice(separator + 1);
  if (!isLoopbackAddress(hostName) || !/^\d{1,5}$/.test(port)) {
    return 'bad-host';
  }
  const localPort = request.socket.localPort;
  if (localPort !== undefined && Number(port) !== localPort) {
    return 'bad-host';
  }
  const origin = request.headers.origin;
  if (origin !== undefined && origin !== '' && origin !== APP_ORIGIN) {
    return 'bad-origin';
  }
  return null;
}

/** 读一个 JSON 对象请求体；超过上限给 BODY_TOO_LARGE，不是 JSON 或不是对象给 null，空体当空对象。 */
export async function readJsonObject(
  request: IncomingMessage,
): Promise<Record<string, unknown> | null | typeof BODY_TOO_LARGE> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk));
    size += buffer.length;
    if (size > MAX_BODY_BYTES) {
      return BODY_TOO_LARGE;
    }
    chunks.push(buffer);
  }
  if (chunks.length === 0) {
    return {};
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown;
  } catch {
    return null;
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    return null;
  }
  return parsed as Record<string, unknown>;
}
