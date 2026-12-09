/*
 * Gemini 连接器进程：调用方（AI 客户端）关掉输入流，连接器自己退出，不留孤儿进程占着端口。
 * 真起一个连接器进程，用临时端口、临时目录，不自动开浏览器。
 */
import { Buffer } from 'node:buffer';
import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import process from 'node:process';
import { fileURLToPath, URL } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { resolveConnectorEnv } from './index.mjs';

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

/** 造一份已装风的扩展目录：清单里带 key（算出扩展编号）和版本。 */
function writeExtensionCopy(dataFolder, version) {
  const extensionDir = join(dataFolder, '设置', '插件数据', 'gemini-bridge', '扩展');
  mkdirSync(extensionDir, { recursive: true });
  writeFileSync(
    join(extensionDir, 'manifest.json'),
    JSON.stringify({
      manifest_version: 3,
      name: '风 · Gemini 助手',
      version,
      key: Buffer.from('feng-extension-key').toString('base64'),
    }),
  );
  return extensionDir;
}

/** 浏览器配置里记着哪些扩展加载路径：照 Chrome 的 Secure Preferences 写。 */
function writeBrowserPaths(localAppData, extensionPaths, profile) {
  const dir = join(localAppData, 'Google', 'Chrome', 'User Data', profile);
  mkdirSync(dir, { recursive: true });
  const settings = {};
  for (const [index, path] of extensionPaths.entries()) {
    settings['extension' + String(index)] = { path, state: 1 };
  }
  writeFileSync(join(dir, 'Secure Preferences'), JSON.stringify({ extensions: { settings } }));
}

describe('Gemini 连接器：浏览器记着的扩展目录', () => {
  it('记着两份扩展目录时挑清单版本最新的那份，配对不写到没加载的旧目录', () => {
    const root = mkdtempSync(join(tmpdir(), 'gemini-index-env-'));
    tempDirs.push(root);
    const localAppData = join(root, 'Local');
    const oldData = join(root, '旧位置', '数据');
    const newData = join(root, '新位置', '数据');
    const oldDir = writeExtensionCopy(oldData, '1.0.0.2');
    const newDir = writeExtensionCopy(newData, '1.0.3');

    // 旧的那份排在前面：照顺序取第一份就会挑错。
    writeBrowserPaths(localAppData, [oldDir, newDir], 'Default');
    const prepared = resolveConnectorEnv({ LOCALAPPDATA: localAppData });
    expect(prepared.dataFolder).toBe(resolve(newData));
    expect(prepared.env['FENG_DATA_DIR']).toBe(resolve(newData));

    // 顺序反过来（另一个 Profile 记的顺序不同）也挑同一份。
    writeBrowserPaths(localAppData, [newDir, oldDir], 'Profile 1');
    expect(resolveConnectorEnv({ LOCALAPPDATA: localAppData }).dataFolder).toBe(resolve(newData));
  });
});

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
