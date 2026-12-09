/**
 * 「Gemini 网页版」插件后端单测：47e31b4 之后只探连接器状态、不自己监听端口、不写引导文件、不转发题目。
 * 状态一律从 gemini-bridge/state 事件取，不读 service.status（已经没有这个 fields 命令）。
 */
import { createServer } from 'node:net';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { WebSocketServer } from 'ws';
import {
  CONNECTOR_VERSION,
  extensionHomeDir,
  pluginSettingsPath,
  tokenPath,
} from '../connector/config.mjs';

const bridgeUrl = new URL('./index.mjs', import.meta.url).href;
// 插件目录只用来拼连接器入口，不落真实磁盘。
const pluginDir = '/virtual/gemini-bridge';
const connectorEntry = join(pluginDir, 'connector', 'index.mjs');
const saveDir = '/virtual/save';
// 「连上过」标记落在插件私有数据目录；内存 fs 的键就是相对路径。
const connectedFile = 'gemini-bridge-connected.json';

function notFound(path) {
  const error = new Error('ENOENT: ' + path);
  error.code = 'ENOENT';
  return error;
}

/**
 * 内存文件系统：只实现插件用到的几个方法，读不到就报 ENOENT，和真实 fs 的判定一致。
 * requireDirs 为 true 时照真实 fs 管文件夹：所在文件夹没建过就写不进去。
 */
function createMemoryFs({ requireDirs = false } = {}) {
  const files = new Map();
  const dirs = new Set();
  return {
    files,
    dirs,
    async readText(path) {
      if (!files.has(path)) throw notFound(path);
      return files.get(path);
    },
    async writeText(path, text) {
      if (requireDirs && !dirs.has(dirname(path))) throw notFound(path);
      files.set(path, text);
    },
    async mkdir(path) {
      for (let at = path; !dirs.has(at) && dirname(at) !== at; at = dirname(at)) dirs.add(at);
    },
  };
}

/**
 * 插件经 ctx 拿事件和能力：上报都进 states，命令经 send 打进来。
 * 插件自己不开服务，所以这里只有事件和 ctx.fs，没有监听端口的替身。
 */
function makeHarness() {
  const listeners = new Map();
  const states = [];
  const stops = [];
  return {
    states,
    emit(event, payload) {
      states.push({ event, payload });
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
    send(event, payload) {
      for (const listener of [...(listeners.get(event) ?? [])]) listener(payload);
    },
    /** 收尾一并解掉插件挂在 ctx 上的事件。 */
    stop() {
      for (const stop of stops.splice(0)) stop();
    },
  };
}

const applied = [];

function makeCtx(harness, disk) {
  return {
    fs: () => disk,
    on: harness.on,
    emit: harness.emit,
    effect: harness.effect,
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
  return port;
}

async function applyPlugin(options = {}) {
  const disk = options.disk ?? createMemoryFs();
  // 探针先读口令；没口令时不该把连接器的拒绝当成端口被占。
  if (options.token !== false) disk.files.set(tokenPath(saveDir), '测试口令');
  const harness = makeHarness();
  const port = options.port ?? (await pickPort());
  const mod = await import(bridgeUrl);
  const provided = new Map();
  const stop = mod.default(makeCtx(harness, disk), {
    pluginDir,
    connectorPort: port,
    connectorSaveDir: options.saveDir ?? saveDir,
    provide(name, value) {
      provided.set(name, value);
      return { dispose() {} };
    },
  });
  const entry = { harness, disk, port, provided, dispose: stop };
  applied.push(entry);
  return entry;
}

/** 扮独立连接器的 /gemini-client 状态口子：只答 status，不接扩展、不交题。 */
async function startFakeConnector(initial) {
  const port = await pickPort();
  let status = initial;
  const clients = new Set();
  const wss = new WebSocketServer({ host: '127.0.0.1', port });
  wss.on('connection', (ws) => {
    clients.add(ws);
    ws.on('close', () => clients.delete(ws));
    ws.on('message', (data) => {
      let frame;
      try {
        frame = JSON.parse(data.toString('utf8'));
      } catch {
        return;
      }
      if (frame === null || typeof frame !== 'object' || frame.op !== 'status') return;
      ws.send(JSON.stringify({ id: frame.id, ok: true, data: status }));
    });
  });
  return {
    port,
    setStatus(next) {
      status = next;
    },
    close() {
      for (const ws of clients) ws.terminate();
      clients.clear();
      return new Promise((resolve) => wss.close(() => resolve()));
    },
  };
}

/** 状态事件里挑出 op=status 的回执；主动上报和命令回执都在里面。 */
function statusReceipts(harness) {
  return harness.states
    .map((state) => state.payload)
    .filter((frame) => typeof frame === 'object' && frame !== null)
    .map((frame) => frame.state)
    .filter((state) => typeof state === 'object' && state !== null)
    .filter((state) => state.op === 'status');
}

function sleep(ms) {
  return new Promise((resolve) => globalThis.setTimeout(resolve, ms));
}

/** 发一条 status 命令，按 requestId 精确取回执，避开异步主动上报的干扰。 */
async function sendStatus(harness, requestId) {
  harness.send('gemini-bridge/command', { op: 'status', requestId });
  const deadline = Date.now() + 5000;
  while (Date.now() <= deadline) {
    const found = statusReceipts(harness).filter((receipt) => receipt.requestId === requestId);
    if (found.length > 0) return found[found.length - 1];
    await sleep(10);
  }
  throw new Error('没收到 status 回执：' + requestId);
}

/** 探针是异步的：轮询发 status，直到字段都合上。 */
async function waitStatus(harness, fields, timeoutMs = 5000) {
  const deadline = Date.now() + timeoutMs;
  let n = 0;
  while (Date.now() <= deadline) {
    const receipt = await sendStatus(harness, 'poll-' + n++);
    if (Object.entries(fields).every(([key, value]) => receipt[key] === value)) return receipt;
    await sleep(20);
  }
  throw new Error('等状态超时：' + JSON.stringify(fields));
}

afterEach(() => {
  for (const entry of applied.splice(0)) {
    entry.dispose();
    entry.harness.stop();
  }
});

describe('Gemini 网页版插件后端：只问连接器状态', () => {
  it('没人起连接器、端口空闲：never，问题为空，带连接器入口和启动配置', async () => {
    const { harness } = await applyPlugin();
    const receipt = await sendStatus(harness, 'req-idle');

    expect(receipt).toMatchObject({
      op: 'status',
      ok: true,
      connection: 'never',
      problem: '',
      extensionVersion: '',
      host: '',
      connectorPath: connectorEntry,
    });
    expect(receipt.connectorLaunch).toMatchObject({
      command: process.execPath,
      args: [connectorEntry],
    });
  });

  it('端口被别的程序占着：报 port-busy，不当成没装扩展', async () => {
    // 一个不答 /gemini-client 的服务占着端口：探针连上就被断掉，问不到连接器。
    const blocker = createServer();
    blocker.on('connection', (socket) => socket.destroy());
    await new Promise((resolve) => blocker.listen(0, '127.0.0.1', resolve));
    const address = blocker.address();
    const port = typeof address === 'object' && address !== null ? address.port : 0;
    try {
      const { harness } = await applyPlugin({ port });
      const receipt = await waitStatus(harness, { problem: 'port-busy' });
      expect(receipt.connection).toBe('never');
      expect(receipt.host).toBe('');
      // 端口被占时插件自己不监听、也不写引导文件：这里只认连接器的回话。
      expect(receipt.connectorPath).toBe(connectorEntry);
    } finally {
      await new Promise((resolve) => blocker.close(resolve));
    }
  });

  it('连接器在：问到连接状态、扩展版本，host 是 connector', async () => {
    const connector = await startFakeConnector({
      connected: true,
      problem: '',
      version: '2.0.0',
      connectorVersion: CONNECTOR_VERSION,
    });
    try {
      const { harness } = await applyPlugin({ port: connector.port });
      const receipt = await waitStatus(harness, { connection: 'connected' });
      expect(receipt).toMatchObject({
        problem: '',
        extensionVersion: '2.0.0',
        connectorVersion: CONNECTOR_VERSION,
        host: 'connector',
      });
    } finally {
      await connector.close();
    }
  });

  it('连接器报的问题（没登录）透传给设置页', async () => {
    const connector = await startFakeConnector({
      connected: true,
      problem: 'not-logged-in',
      version: '2.0.0',
      connectorVersion: CONNECTOR_VERSION,
    });
    try {
      const { harness } = await applyPlugin({ port: connector.port });
      const receipt = await waitStatus(harness, { problem: 'not-logged-in' });
      expect(receipt.connection).toBe('connected');
    } finally {
      await connector.close();
    }
  });

  it('连接器下线：disconnected，重启插件后还认得', async () => {
    const connector = await startFakeConnector({
      connected: true,
      problem: '',
      version: '2.0.0',
      connectorVersion: CONNECTOR_VERSION,
    });
    try {
      const first = await applyPlugin({ port: connector.port });
      await waitStatus(first.harness, { connection: 'connected' });
      // 「连上过」标记落盘是异步的，等它进内存 fs。
      const deadline = Date.now() + 2000;
      while (!first.disk.files.has(connectedFile) && Date.now() <= deadline) await sleep(20);
      expect(first.disk.files.has(connectedFile)).toBe(true);
      await connector.close();
      const gone = await waitStatus(first.harness, { connection: 'disconnected' });
      expect(gone.problem).toBe('');
      first.dispose();

      const second = await applyPlugin({ port: connector.port, disk: first.disk });
      const receipt = await waitStatus(second.harness, { connection: 'disconnected' });
      expect(receipt.host).toBe('');
    } finally {
      await connector.close();
    }
  });

  it('连接器状态变化会主动上报，不用界面轮询', async () => {
    const connector = await startFakeConnector({
      connected: false,
      problem: '',
      version: '1.0.0',
      connectorVersion: CONNECTOR_VERSION,
    });
    try {
      const { harness } = await applyPlugin({ port: connector.port });
      await waitStatus(harness, { connection: 'never' });
      connector.setStatus({
        connected: true,
        problem: '',
        version: '1.1.0',
        connectorVersion: CONNECTOR_VERSION,
      });
      const deadline = Date.now() + 5000;
      while (Date.now() <= deadline) {
        const active = statusReceipts(harness).filter((receipt) => receipt.requestId === '');
        if (
          active.some(
            (receipt) => receipt.connection === 'connected' && receipt.extensionVersion === '1.1.0',
          )
        ) {
          return;
        }
        await sleep(20);
      }
      throw new Error('等主动上报超时');
    } finally {
      await connector.close();
    }
  });

  it('status 命令按 requestId 回当下状态，带上扩展目录和两件准备情况', async () => {
    const { harness } = await applyPlugin();
    const receipt = await sendStatus(harness, 'req-status');
    expect(receipt).toMatchObject({
      requestId: 'req-status',
      op: 'status',
      ok: true,
      connectorVersion: '',
      connectorNotice: '',
      extensionDir: extensionHomeDir(saveDir),
      extensionReady: false,
      bootstrapReady: false,
    });
  });

  it('扩展目录和引导文件备好后状态如实报出来', async () => {
    const save = '/virtual/save-ready';
    const ext = extensionHomeDir(save);
    const disk = createMemoryFs();
    disk.files.set(join(ext, 'manifest.json'), '{}');
    disk.files.set(join(ext, 'src', 'service-worker.js'), '');
    const { harness } = await applyPlugin({ saveDir: save, disk });
    expect(await sendStatus(harness, 'req-ready')).toMatchObject({
      extensionDir: ext,
      extensionReady: true,
      bootstrapReady: false,
    });
    disk.files.set(join(ext, 'src', 'bootstrap.js'), 'self.FENG_BRIDGE = {};');
    expect(await waitStatus(harness, { bootstrapReady: true })).toMatchObject({
      extensionReady: true,
      bootstrapReady: true,
    });
  });

  it('旧连接器占着端口：写明版本不符，不静默当它还在代问', async () => {
    const connector = await startFakeConnector({
      connected: true,
      problem: '',
      version: '2.0.0',
      connectorVersion: '0.9.0',
    });
    try {
      const { harness } = await applyPlugin({ port: connector.port });
      const receipt = await waitStatus(harness, { problem: 'port-busy' });
      expect(receipt).toMatchObject({ connectorVersion: '0.9.0', host: '', connection: 'never' });
      expect(receipt.connectorNotice).toContain('旧连接器占着端口');
      expect(receipt.connectorNotice).toContain('0.9.0');
    } finally {
      await connector.close();
    }
  });

  it('口令文件缺失：不把占端口误报成 port-busy', async () => {
    const blocker = createServer();
    blocker.on('connection', (socket) => socket.destroy());
    await new Promise((resolve) => blocker.listen(0, '127.0.0.1', resolve));
    const address = blocker.address();
    const port = typeof address === 'object' && address !== null ? address.port : 0;
    try {
      const { harness } = await applyPlugin({ port, token: false });
      const receipt = await sendStatus(harness, 'req-no-token');
      expect(receipt).toMatchObject({ problem: '', host: '', connection: 'never' });
    } finally {
      await new Promise((resolve) => blocker.close(resolve));
    }
  });

  it('未知 op 回错误；ask / result 已不认识', async () => {
    const { harness } = await applyPlugin();
    for (const op of ['不知道', 'ask', 'result']) {
      harness.send('gemini-bridge/command', { op, requestId: 'req-' + op });
      expect(harness.states[harness.states.length - 1]?.payload?.state).toMatchObject({
        requestId: 'req-' + op,
        op,
        ok: false,
        error: expect.stringContaining('不认识的命令'),
      });
    }
  });

  it('非默认端口时启动配置带上同一个 PORT', async () => {
    const port = await pickPort();
    const { harness } = await applyPlugin({ port });
    const receipt = await sendStatus(harness, 'req-port');
    expect(receipt.connectorLaunch.env).toMatchObject({
      ELECTRON_RUN_AS_NODE: '1',
      PORT: String(port),
    });
  });

  it('service 只给连接器入口和启动配置，没有 status、ask 这类转发口', async () => {
    const { provided } = await applyPlugin();
    const service = provided.get('service');
    expect(service).toBeDefined();
    expect(service.connectorEntry).toBe(connectorEntry);
    expect(service.connectorLaunch).toMatchObject({ args: [connectorEntry] });
    expect(service).not.toHaveProperty('status');
    expect(service).not.toHaveProperty('ask');
  });
});

describe('Gemini 网页版插件后端：扩展目录与引导文件位置', () => {
  it('扩展目录跟着插件数据目录走，没数据目录时回落到口令旁边', async () => {
    const mod = await import(bridgeUrl);
    expect(mod.extensionDirOf('/data', '/save').replace(/\\/g, '/')).toBe(
      '/data/设置/插件数据/gemini-bridge/扩展',
    );
    expect(mod.extensionDirOf('', '/save/Gemini').replace(/\\/g, '/')).toBe(
      '/save/Gemini/.扩展/gemini-bridge',
    );
  });

  it('引导文件位置只算路径，落在扩展目录的 src 下', async () => {
    const mod = await import(bridgeUrl);
    const extensionDir = join('/data/设置/插件数据/gemini-bridge', '扩展');
    const paths = mod.bootstrapPaths(extensionDir);
    expect(paths.dir).toBe(join(extensionDir, 'src'));
    expect(paths.file).toBe(join(extensionDir, 'src', 'bootstrap.js'));
  });

  it('插件目录决定连接器入口，不给时回落到插件目录旁边那份', async () => {
    const mod = await import(bridgeUrl);
    expect(mod.connectorEntryOf(pluginDir)).toBe(connectorEntry);
    expect(mod.connectorEntryOf('')).toMatch(/connector[\\/]index\.mjs$/);
  });
});

/** 等某个 requestId 的回执（任何 op）。 */
async function receiptOf(harness, requestId) {
  const deadline = Date.now() + 5000;
  while (Date.now() <= deadline) {
    const found = harness.states
      .map((state) => state.payload?.state)
      .filter(
        (state) => typeof state === 'object' && state !== null && state.requestId === requestId,
      );
    if (found.length > 0) return found[found.length - 1];
    await sleep(10);
  }
  throw new Error('没收到回执：' + requestId);
}

describe('Gemini 网页版插件后端：用完删会话的开关', () => {
  it('默认开着（用完当即删）：状态里 keepChats 为 false', async () => {
    const { harness } = await applyPlugin();
    expect((await sendStatus(harness, 'req-keep-default')).keepChats).toBe(false);
  });

  it('改成留着：写进连接器每题现读的设置文件，回新状态；改回去写回 false', async () => {
    const { harness, disk } = await applyPlugin();
    harness.send('gemini-bridge/command', {
      op: 'set-keep-chats',
      requestId: 'req-keep-on',
      keepChats: true,
    });
    expect(await receiptOf(harness, 'req-keep-on')).toMatchObject({
      op: 'status',
      ok: true,
      keepChats: true,
    });
    expect(JSON.parse(disk.files.get(pluginSettingsPath(saveDir)))).toEqual({ keepChats: true });

    harness.send('gemini-bridge/command', {
      op: 'set-keep-chats',
      requestId: 'req-keep-off',
      keepChats: false,
    });
    expect(await receiptOf(harness, 'req-keep-off')).toMatchObject({ keepChats: false });
    expect(JSON.parse(disk.files.get(pluginSettingsPath(saveDir)))).toEqual({ keepChats: false });
  });

  it('连接器没跑过、.连接器 文件夹还没有：先建文件夹再写，照样存得上', async () => {
    const disk = createMemoryFs({ requireDirs: true });
    const { harness } = await applyPlugin({ disk });
    harness.send('gemini-bridge/command', {
      op: 'set-keep-chats',
      requestId: 'req-keep-fresh',
      keepChats: true,
    });
    expect(await receiptOf(harness, 'req-keep-fresh')).toMatchObject({
      op: 'status',
      ok: true,
      keepChats: true,
    });
    expect(disk.dirs.has(dirname(pluginSettingsPath(saveDir)))).toBe(true);
    expect(JSON.parse(disk.files.get(pluginSettingsPath(saveDir)))).toEqual({ keepChats: true });
  });

  it('设置文件写不进去：回 ok:false 和原因，开关照旧', async () => {
    const disk = createMemoryFs();
    const write = disk.writeText.bind(disk);
    disk.writeText = async (path, text) => {
      if (path === pluginSettingsPath(saveDir)) throw new Error('只读');
      return write(path, text);
    };
    const { harness } = await applyPlugin({ disk });
    harness.send('gemini-bridge/command', {
      op: 'set-keep-chats',
      requestId: 'req-keep-fail',
      keepChats: true,
    });
    expect(await receiptOf(harness, 'req-keep-fail')).toMatchObject({
      op: 'set-keep-chats',
      ok: false,
      error: expect.stringContaining('开关没存上'),
    });
    expect((await sendStatus(harness, 'req-keep-after')).keepChats).toBe(false);
  });
});
