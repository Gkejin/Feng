import { createServer } from 'node:net';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { WebSocket } from 'ws';
import { tokenPath } from '../connector/config.mjs';

const serverUrl = new URL('./index.mjs', import.meta.url).href;
// 插件只经 ctx.fs 碰文件，测试替身用内存表：路径只是字符串，不落真实磁盘，也不留临时目录。
const pluginDir = '/virtual/gemini-bridge';
const saveDir = '/virtual/save';
// 插件数据目录：基座下发的 resources.dataDir，扩展目录就在它下面一层。
const pluginDataDir = '/virtual/data/设置/插件数据/gemini-bridge';
// 引导文件落在插件数据目录里的扩展稳定目录，不再写在插件目录里。
const bootstrapFile = join(pluginDataDir, '扩展', 'src', 'bootstrap.js');
const tokenFile = tokenPath(saveDir);
const disposers = [];
const usedPorts = [];

function sleep(ms) {
  return new Promise((resolve) => globalThis.setTimeout(resolve, ms));
}

/** 内存文件系统：只实现插件用到的四个方法，读不到就报 ENOENT，和真实 fs 的判定一致。 */
function createMemoryFs() {
  const files = new Map();
  const dirs = new Set();
  return {
    files,
    dirs,
    async readText(path) {
      if (!files.has(path)) {
        const error = new Error('ENOENT: ' + path);
        error.code = 'ENOENT';
        throw error;
      }
      return files.get(path);
    },
    async writeText(path, text) {
      files.set(path, text);
    },
    async mkdir(path) {
      dirs.add(path);
    },
    async remove(path) {
      files.delete(path);
    },
  };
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

/** 服务端只按 ctx.fs(scope) 拿文件系统；替身忽略白名单，读写都落在内存表。 */
function makeCtx(disk) {
  const listeners = new Map();
  const stops = [];
  // 插件主动上报都走 ctx.emit，按事件记下来，测试才好核对外壳收到了什么。
  const events = [];
  return {
    events,
    fs: () => disk,
    emit(event, payload) {
      events.push({ event, payload });
      for (const listener of listeners.get(event) ?? []) listener(payload);
    },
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

async function applyPlugin(disk, port) {
  const mod = await import(serverUrl);
  const ctx = makeCtx(disk);
  let service;
  const dispose = mod.default(ctx, {
    pluginDir,
    dataDir: pluginDataDir,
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
  // 测试要核对插件主动发出的状态事件，把替身记下的事件表挂上去。
  service.events = ctx.events;
  return service;
}

function parseBridge(text) {
  const url = /url:\s*'([^']+)'/.exec(text)?.[1];
  const token = /token:\s*'([^']+)'/.exec(text)?.[1];
  if (!url || !token) throw new Error('引导文件还没写完');
  return { url, token };
}

async function waitBootstrap(disk, timeoutMs = 4000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() <= deadline) {
    const text = disk.files.get(bootstrapFile);
    if (text !== undefined) {
      try {
        return parseBridge(text);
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
});

/** 扮扩展那一侧：带口令连上，发 hello，等到 hello-ok 才算真连上。 */
async function connectExtension(bridge) {
  const ws = new WebSocket(bridge.url + '?token=' + bridge.token);
  await new Promise((resolve, reject) => {
    ws.once('open', resolve);
    ws.once('error', reject);
  });
  const frames = [];
  ws.on('message', (data) => {
    try {
      frames.push(JSON.parse(data.toString('utf8')));
    } catch {
      // 坏帧按扩展侧忽略，测试只看发出去的帧。
    }
  });
  ws.send(JSON.stringify({ type: 'hello', version: '1.0.0' }));
  const deadline = Date.now() + 4000;
  while (Date.now() <= deadline) {
    if (frames.some((frame) => frame.type === 'hello-ok')) return { ws, frames };
    await sleep(20);
  }
  throw new Error('等 hello-ok 超时');
}

/** 等一个条件成立，短轮询，超时抛错，避免测试无限挂着。 */
async function waitUntil(check, hint, timeoutMs = 4000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() <= deadline) {
    if (check()) return;
    await sleep(20);
  }
  throw new Error('等' + hint + '超时');
}

describe('Gemini 应用内插件与连接器共用固定端口和口令', () => {
  it('两次启动读到同一份口令，监听端口不随机漂移', async () => {
    const disk = createMemoryFs();
    const port = await pickPort();
    const first = await applyPlugin(disk, port);
    const firstBridge = await waitBootstrap(disk);
    expect(new URL(firstBridge.url).port).toBe(String(port));
    expect(firstBridge.token).toMatch(/^[0-9a-f]{64}$/);
    expect(disk.files.get(tokenFile).trim()).toBe(firstBridge.token);
    expect(first.status()).toMatchObject({ port });

    disk.files.delete(bootstrapFile);
    for (const dispose of disposers.splice(0).reverse()) dispose();
    await waitPortFree(port);

    const second = await applyPlugin(disk, port);
    const secondBridge = await waitBootstrap(disk);
    expect(secondBridge.token).toBe(firstBridge.token);
    expect(secondBridge.url).toBe(firstBridge.url);
    expect(second.status()).toMatchObject({ port });
  });

  it('端口被占时不写引导文件、不删已有引导文件，状态里说明由另一个连接器占着', async () => {
    const disk = createMemoryFs();
    const port = await pickPort();
    const blocker = createServer();
    await new Promise((resolve, reject) => {
      blocker.once('error', reject);
      blocker.listen(port, '127.0.0.1', resolve);
    });
    try {
      disk.files.set(bootstrapFile, '旧引导文件');

      const service = await applyPlugin(disk, port);
      const deadline = Date.now() + 4000;
      while (!service.status().bootstrapError) {
        if (Date.now() > deadline) throw new Error('等端口冲突状态超时');
        await sleep(30);
      }
      expect(service.status().bootstrapError).toContain('扩展由另一个连接器占着');
      expect(service.status().port).toBe(0);
      expect(disk.files.get(bootstrapFile)).toBe('旧引导文件');
      expect(disk.files.has(tokenFile)).toBe(false);
    } finally {
      for (const dispose of disposers.splice(0).reverse()) dispose();
      await new Promise((resolve) => blocker.close(resolve));
    }
  });

  it('带步骤后缀的 page-changed 仍把问题记成 page-error', async () => {
    const disk = createMemoryFs();
    const port = await pickPort();
    const service = await applyPlugin(disk, port);
    const bridge = await waitBootstrap(disk);
    const { ws, frames } = await connectExtension(bridge);
    disposers.push(() => {
      try {
        ws.close();
      } catch {
        // 已经断了的连接，忽略。
      }
    });

    const id = service.ask('查一下这个题目');
    // 连上后 pump 立刻把题发出去，等到真正发 ask 帧再回错误，免得错误先到、对不上编号。
    await waitUntil(
      () => frames.some((frame) => frame.type === 'ask' && frame.id === id),
      'ask 帧',
    );
    ws.send(JSON.stringify({ type: 'error', id, reason: 'page-changed:deep-research:plus' }));

    await waitUntil(() => service.result(id).status === 'failed', '失败结果');
    expect(service.result(id)).toMatchObject({
      status: 'failed',
      error: 'page-changed:deep-research:plus',
    });
    const problems = service.events
      .filter((item) => item.event === 'gemini-bridge/state')
      .map((item) => item.payload.state.problem);
    expect(problems).toContain('page-error');
  });
});
