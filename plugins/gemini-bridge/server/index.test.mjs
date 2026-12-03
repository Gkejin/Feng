import { createRequire } from 'node:module';
// 插件服务端禁源码静态导入 fs；测试替身只读写系统临时目录，用 CommonJS 入口取同一份内置模块。
const require = createRequire(import.meta.url);
const { existsSync, mkdtempSync, readFileSync, rmSync } = require('node:fs');
const { mkdir, readFile, rm, writeFile } = require('node:fs/promises');
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { tokenPath } from '../connector/config.mjs';

const serverUrl = new URL('./index.mjs', import.meta.url).href;
const pluginDir = mkdtempSync(join(tmpdir(), 'gemini-bridge-server-'));
const saveDir = mkdtempSync(join(tmpdir(), 'gemini-bridge-save-'));
const bootstrapFile = join(pluginDir, 'extension', 'src', 'bootstrap.js');
const tokenFile = tokenPath(saveDir);
const disposers = [];
const usedPorts = [];

function sleep(ms) {
  return new Promise((resolve) => globalThis.setTimeout(resolve, ms));
}

/** 找一个当前空闲的临时端口，测试不碰真实的 18765。 */
async function pickPort() {
  const probe = createServer();
  await new Promise((resolve, reject) => {
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', resolve);
  });
  const address = probe.address();
  const port = typeof address === 'object' && address !== null ? address.port : 0;
  await new Promise((resolve) => probe.close(resolve));
  usedPorts.push(port);
  return port;
}

/** 服务端只按 ctx.fs(scope) 拿文件系统；测试替身忽略白名单，直接落系统临时目录。 */
function makeCtx() {
  const listeners = new Map();
  const stops = [];
  return {
    fs: () => ({
      async readText(path) {
        return readFile(path, 'utf8');
      },
      async writeText(path, text) {
        await mkdir(dirname(path), { recursive: true });
        await writeFile(path, text, 'utf8');
      },
      async mkdir(path, options) {
        await mkdir(path, options ?? { recursive: true });
      },
      async remove(path) {
        await rm(path, { force: true });
      },
    }),
    emit() {},
    on(event, listener) {
      const list = listeners.get(event) ?? [];
      list.push(listener);
      listeners.set(event, list);
      return () => {
        const at = list.indexOf(listener);
        if (at >= 0) list.splice(at, 1);
      };
    },
    effect(fn) {
      const stop = fn();
      if (typeof stop === 'function') stops.push(stop);
    },
    dispose() {
      for (const stop of stops.splice(0)) stop();
    },
  };
}

async function applyPlugin(port) {
  const mod = await import(serverUrl);
  const ctx = makeCtx();
  let service;
  const dispose = mod.default(ctx, {
    pluginDir,
    connectorSaveDir: saveDir,
    connectorPort: port,
    provide(name, value) {
      if (name === 'service') service = value;
      return { dispose() {} };
    },
  });
  disposers.push(() => {
    dispose();
    ctx.dispose();
  });
  if (!service) throw new Error('插件没登记 service');
  return service;
}

function parseBridge(text) {
  const url = /url:\s*'([^']+)'/.exec(text)?.[1];
  const token = /token:\s*'([^']+)'/.exec(text)?.[1];
  if (!url || !token) throw new Error('引导文件还没写完');
  return { url, token };
}

async function waitBootstrap(timeoutMs = 4000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() <= deadline) {
    if (existsSync(bootstrapFile)) {
      try {
        return parseBridge(readFileSync(bootstrapFile, 'utf8'));
      } catch {
        // 文件刚建出来还没写完，下一轮再读。
      }
    }
    await sleep(30);
  }
  throw new Error('等引导文件超时');
}

/** dispose 是同步的，等端口真正释放再起下一次监听，避免测试之间互相占端口。 */
async function waitPortFree(port, timeoutMs = 4000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() <= deadline) {
    const free = await new Promise((resolve) => {
      const probe = createServer();
      probe.once('error', () => resolve(false));
      probe.listen(port, '127.0.0.1', () => {
        probe.close(() => resolve(true));
      });
    });
    if (free) return;
    await sleep(30);
  }
  throw new Error('端口 ' + port + ' 一直没释放');
}

afterEach(async () => {
  for (const dispose of disposers.splice(0).reverse()) dispose();
  for (const port of usedPorts.splice(0)) await waitPortFree(port).catch(() => {});
  rmSync(bootstrapFile, { force: true });
  rmSync(tokenFile, { force: true });
});

describe('Gemini 应用内插件与连接器共用固定端口和口令', () => {
  it('两次启动读到同一份口令，监听端口不随机漂移', async () => {
    const port = await pickPort();
    const first = await applyPlugin(port);
    const firstBridge = await waitBootstrap();
    expect(new URL(firstBridge.url).port).toBe(String(port));
    expect(firstBridge.token).toMatch(/^[0-9a-f]{64}$/);
    expect(readFileSync(tokenFile, 'utf8').trim()).toBe(firstBridge.token);
    expect(first.status()).toMatchObject({ port });

    rmSync(bootstrapFile, { force: true });
    for (const dispose of disposers.splice(0).reverse()) dispose();
    await waitPortFree(port);

    const second = await applyPlugin(port);
    const secondBridge = await waitBootstrap();
    expect(secondBridge.token).toBe(firstBridge.token);
    expect(secondBridge.url).toBe(firstBridge.url);
    expect(second.status()).toMatchObject({ port });
  });

  it('端口被占时不写引导文件、不删已有引导文件，状态里说明由另一个连接器占着', async () => {
    const port = await pickPort();
    const blocker = createServer();
    await new Promise((resolve, reject) => {
      blocker.once('error', reject);
      blocker.listen(port, '127.0.0.1', resolve);
    });
    try {
      await mkdir(dirname(bootstrapFile), { recursive: true });
      await writeFile(bootstrapFile, '旧引导文件', 'utf8');

      const service = await applyPlugin(port);
      const deadline = Date.now() + 4000;
      while (!service.status().bootstrapError) {
        if (Date.now() > deadline) throw new Error('等端口冲突状态超时');
        await sleep(30);
      }
      expect(service.status().bootstrapError).toContain('扩展由另一个连接器占着');
      expect(service.status().port).toBe(0);
      expect(readFileSync(bootstrapFile, 'utf8')).toBe('旧引导文件');
      expect(existsSync(tokenFile)).toBe(false);
    } finally {
      for (const dispose of disposers.splice(0).reverse()) dispose();
      await new Promise((resolve) => blocker.close(resolve));
    }
  });
});
