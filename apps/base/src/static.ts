import { createReadStream, type Stats } from 'node:fs';
import { stat } from 'node:fs/promises';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { extname, resolve, sep } from 'node:path';
import type { Readable } from 'node:stream';

const BASE_ORIGIN = 'http://127.0.0.1';

const MIME_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};

export function resolveStaticPath(root: string, requestUrl: string): string | null {
  if (
    requestUrl.includes('..') ||
    /%2e/i.test(requestUrl) ||
    requestUrl.includes('\\') ||
    /%5c/i.test(requestUrl) ||
    requestUrl.includes('\0') ||
    /%00/i.test(requestUrl)
  ) {
    return null;
  }

  let url: URL;
  try {
    url = new URL(requestUrl, BASE_ORIGIN);
  } catch {
    return null;
  }
  if (url.origin !== BASE_ORIGIN) {
    return null;
  }

  let pathname: string;
  try {
    pathname = decodeURIComponent(url.pathname);
  } catch {
    return null;
  }
  if (pathname.includes('\\') || pathname.includes('\0')) {
    return null;
  }

  const segments = pathname.split('/').filter((segment) => segment !== '');
  if (segments.some((segment) => segment === '..' || segment === '.')) {
    return null;
  }

  const rootPath = resolve(root);
  const relative = segments.length === 0 ? 'index.html' : segments.join('/');
  const filePath = resolve(rootPath, relative);
  if (filePath !== rootPath && !filePath.startsWith(rootPath + sep)) {
    return null;
  }
  return filePath;
}

/**
 * 把文件流接到响应上并吞掉流中途的错误（如文件被删、读取句柄失效）。
 * 头还没发出时回 500；头已发出只能销毁响应，不能再写状态码，否则报文畸形。
 * 两条路都不让 error 冒成未捕获异常，避免把基座进程带崩。
 */
export function pipeFileStream(
  stream: Readable,
  response: ServerResponse,
  contentType: string,
): void {
  stream.on('error', () => {
    if (response.headersSent) {
      if (!response.writableEnded) {
        response.destroy();
      }
      return;
    }
    response.writeHead(500);
    response.end();
  });
  response.setHeader('content-type', contentType);
  stream.pipe(response);
}

export async function serveFile(
  request: IncomingMessage,
  response: ServerResponse,
  filePath: string,
): Promise<void> {
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    response.writeHead(405);
    response.end();
    return;
  }

  let fileStat: Stats;
  try {
    fileStat = await stat(filePath);
  } catch {
    response.writeHead(404);
    response.end();
    return;
  }
  if (!fileStat.isFile()) {
    response.writeHead(404);
    response.end();
    return;
  }

  const contentType = MIME_TYPES[extname(filePath)] ?? 'application/octet-stream';
  if (request.method === 'HEAD') {
    response.writeHead(200, { 'content-type': contentType });
    response.end();
    return;
  }
  pipeFileStream(createReadStream(filePath), response, contentType);
}

export async function serveStatic(
  request: IncomingMessage,
  response: ServerResponse,
  root: string,
): Promise<void> {
  const filePath = resolveStaticPath(root, request.url ?? '');
  if (filePath === null) {
    response.writeHead(400);
    response.end();
    return;
  }
  await serveFile(request, response, filePath);
}
