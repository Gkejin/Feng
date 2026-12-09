/*
 * Gemini 连接器进程：调用方（AI 客户端）关掉输入流，连接器自己退出，不留孤儿进程占着端口。
 * 真起一个连接器进程，用临时端口、临时目录，不自动开浏览器。
 */
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import process from 'node:process';
import { fileURLToPath, URL } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';

const INDEX_FILE = fileURLToPath(new URL('./index.mjs', import.meta.url));
const tempDirs = [];
const children = [];

afterEach(() => {
  for (const child of children.splice(0)) if (child.exitCode === null) child.kill();
  for (const dir of tempDirs.splice(0))
    rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
});

async function freePort() {
  const server = createServer();
  await new Promise((ok) => server.listen(0, '127.0.0.1', ok));
  const address = server.address();
  if (address === null || typeof address === 'string') throw new Error('没拿到空闲端口');
  const port = address.port;
  await new Promise((ok) => server.close(() => ok()));
  return port;
}

describe('Gemini 连接器进程', () => {
  it('调用方关掉输入流：连接器自己退出（退出码 0）', async () => {
    const root = mkdtempSync(join(tmpdir(), 'gemini-index-'));
    tempDirs.push(root);
    const port = await freePort();
    const child = spawn(
      process.execPath,
      [
        INDEX_FILE,
        '--port',
        String(port),
        '--extension-dir',
        join(root, 'ext'),
        '--save-dir',
        join(root, 'save'),
        '--no-auto-browser',
      ],
      { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true },
    );
    children.push(child);
    const exited = new Promise((resolve) => child.once('exit', (code) => resolve(code)));
    // 等它起来（MCP 服务就绪后才开始读输入流），再关输入流。
    await new Promise((resolve) => globalThis.setTimeout(resolve, 1500));
    child.stdin.end();
    const code = await Promise.race([
      exited,
      new Promise((resolve) => globalThis.setTimeout(() => resolve('超时没退出'), 10000)),
    ]);
    expect(code).toBe(0);
  }, 20000);
});
