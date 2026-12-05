import { createServer as createHttpServer } from 'node:http';
import { createServer } from 'node:net';
import { isAbsolute, join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { WebSocket, WebSocketServer } from 'ws';
import { DEFAULT_PORT, tokenPath } from '../connector/config.mjs';

// 只断言算出的端口时用：插件照常建服务，listen 只记下传进来的端口，不真的占 18765。
const httpHook = vi.hoisted(() => ({ capture: null }));
vi.mock('node:http', async (importOriginal) => {
  const actual = await importOriginal();
  return {
    ...actual,
    createServer: (...args) => {
      const capture = httpHook.capture;
      if (capture === null) return actual.createServer(...args);
      const fake = {
        on: () => fake,
        once: () => fake,
        listen: (port) => {
          capture(port);
          return fake;
        },
        address: () => null,
        close: () => {},
      };
      return fake;
    },
  };
});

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
// 扮独立连接器的假服务，收尾一并关掉；测试不碰真实磁盘和端口 18765。
const connectorServers = [];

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

/** 起插件：resources 由用例给，测试要注入哪几项就传哪几项。 */
async function applyPluginWith(disk, extraResources = {}) {
  const mod = await import(serverUrl);
  const ctx = makeCtx(disk);
  let service;
  const dispose = mod.default(ctx, {
    pluginDir,
    dataDir: pluginDataDir,
    connectorSaveDir: saveDir,
    ...extraResources,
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
  // 测试要核对插件主动发出的状态事件、也要发状态命令，把替身挂上去。
  service.events = ctx.events;
  service.ctx = ctx;
  return service;
}

/** 注入空闲端口起插件：多数用例走这条，不和本机真实连接器抢端口。 */
async function applyPlugin(disk, port) {
  return await applyPluginWith(disk, { connectorPort: port });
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
  for (const close of connectorServers.splice(0)) await close();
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

/** 改过 process.env 的用例收尾要还原，免得串到同文件后面的用例。 */
function restoreEnv(key, previous) {
  if (previous === undefined) delete process.env[key];
  else process.env[key] = previous;
}

/** 插件主动上报过的连接状态，按发出去的顺序。 */
function reportedStates(service) {
  return service.events
    .filter((item) => item.event === 'gemini-bridge/state')
    .map((item) => item.payload.state);
}

/**
 * 扮独立连接器占住端口：/gemini-bridge 收扩展 hello，/gemini-client 回 status。
 * 形状和 bridge.mjs 一致，测试不碰真实连接器的数据目录。
 */
async function startConnector(port, token) {
  const server = createHttpServer();
  const wss = new WebSocketServer({ noServer: true });
  let connected = false;
  wss.on('connection', (ws) => {
    ws.on('message', (data) => {
      let frame;
      try {
        frame = JSON.parse(data.toString('utf8'));
      } catch {
        return;
      }
      if (frame.type === 'hello') {
        connected = true;
        ws.send(JSON.stringify({ type: 'hello-ok' }));
      }
    });
    ws.on('close', () => {
      connected = false;
    });
  });
  wss.on('client', (ws) => {
    ws.on('message', (data) => {
      let frame;
      try {
        frame = JSON.parse(data.toString('utf8'));
      } catch {
        return;
      }
      if (frame.op !== 'status') return;
      ws.send(
        JSON.stringify({
          id: frame.id,
          ok: true,
          data: { connected, problem: '', version: connected ? '1.0.0' : '' },
        }),
      );
    });
  });
  server.on('upgrade', (req, socket, head) => {
    let url;
    try {
      url = new URL(req.url ?? '', 'http://127.0.0.1');
    } catch {
      socket.destroy();
      return;
    }
    const isClient = url.pathname === '/gemini-client';
    if (
      url.searchParams.get('token') !== token ||
      (!isClient && url.pathname !== '/gemini-bridge')
    ) {
      socket.destroy();
      return;
    }
    wss.handleUpgrade(req, socket, head, (ws) => {
      wss.emit(isClient ? 'client' : 'connection', ws);
    });
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', resolve);
  });
  connectorServers.push(async () => {
    for (const ws of wss.clients) {
      try {
        ws.terminate();
      } catch {
        // 已经断了。
      }
    }
    await new Promise((resolve) => wss.close(() => resolve()));
    await new Promise((resolve) => server.close(() => resolve()));
  });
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

  it('本进程占着端口时状态看自己的扩展，host 是 feng，还带连接器入口路径', async () => {
    const disk = createMemoryFs();
    const port = await pickPort();
    const service = await applyPlugin(disk, port);
    const bridge = await waitBootstrap(disk);
    const { ws } = await connectExtension(bridge);
    disposers.push(() => {
      try {
        ws.close();
      } catch {
        // 已经断了的连接，忽略。
      }
    });

    await waitUntil(
      () => reportedStates(service).some((state) => state.connection === 'connected'),
      '插件上报已连接',
    );
    const state = reportedStates(service).at(-1);
    expect(state).toMatchObject({ connection: 'connected', host: 'feng' });
    expect(isAbsolute(state.connectorPath)).toBe(true);
    expect(state.connectorPath.replace(/\\/g, '/')).toMatch(/\/connector\/index\.mjs$/);
  });

  it('状态帧和 service 都带整套连接器启动配置，没设 FENG_DATA_DIR 时不带这个键', async () => {
    const previous = process.env.FENG_DATA_DIR;
    const disk = createMemoryFs();
    const port = await pickPort();
    try {
      delete process.env.FENG_DATA_DIR;
      const service = await applyPlugin(disk, port);
      const launch = service.connectorLaunch;
      // 打包后的风用自己的程序当 Node 跑，不写死 node。
      expect(launch.command).toBe(process.execPath);
      expect(isAbsolute(launch.command)).toBe(true);
      expect(launch.args).toHaveLength(1);
      expect(isAbsolute(launch.args[0])).toBe(true);
      expect(launch.args[0].replace(/\\/g, '/')).toMatch(/\/connector\/index\.mjs$/);
      // 端口不是默认的 18765，启动配置带上同一个端口。
      expect(launch.env).toEqual({ ELECTRON_RUN_AS_NODE: '1', PORT: String(port) });
      // connectorEntry 还是那个入口，和启动配置里的同一个。
      expect(service.connectorEntry).toBe(launch.args[0]);

      // 设置页走 status 命令拿这套配置：回执里也得带。
      service.ctx.emit('gemini-bridge/command', { op: 'status', requestId: 'launch' });
      await waitUntil(
        () => reportedStates(service).some((state) => state.requestId === 'launch'),
        'status 命令回执',
      );
      const state = reportedStates(service).find((item) => item.requestId === 'launch');
      expect(state.connectorLaunch).toEqual(launch);
    } finally {
      restoreEnv('FENG_DATA_DIR', previous);
    }
  });

  it('插件进程环境有 FENG_DATA_DIR 时 connectorLaunch 带上同值', async () => {
    const previous = process.env.FENG_DATA_DIR;
    const disk = createMemoryFs();
    const port = await pickPort();
    try {
      process.env.FENG_DATA_DIR = '/virtual/feng-data';
      const service = await applyPlugin(disk, port);
      expect(service.connectorLaunch.env).toEqual({
        ELECTRON_RUN_AS_NODE: '1',
        FENG_DATA_DIR: '/virtual/feng-data',
        PORT: String(port),
      });
    } finally {
      restoreEnv('FENG_DATA_DIR', previous);
    }
  });

  it('没注入 connectorPort 时按 FENG_GEMINI_PORT 监听，启动配置带同一个 PORT', async () => {
    const previous = process.env.FENG_GEMINI_PORT;
    const disk = createMemoryFs();
    const port = await pickPort();
    try {
      process.env.FENG_GEMINI_PORT = String(port);
      const service = await applyPluginWith(disk);
      // 插件就在这个端口上监听，扩展拿到的引导文件也指向它。
      await waitUntil(() => service.status().port === port, '在 FENG_GEMINI_PORT 上监听');
      const bridge = await waitBootstrap(disk);
      expect(bridge.url).toBe('ws://127.0.0.1:' + port + '/gemini-bridge');
      // 别的客户端拉起的连接器跟着听同一个端口。
      expect(service.connectorLaunch.env.PORT).toBe(String(port));

      service.ctx.emit('gemini-bridge/command', { op: 'status', requestId: 'env-port' });
      await waitUntil(
        () => reportedStates(service).some((state) => state.requestId === 'env-port'),
        'status 命令回执',
      );
      const state = reportedStates(service).find((item) => item.requestId === 'env-port');
      expect(state.connectorLaunch.env.PORT).toBe(String(port));
    } finally {
      restoreEnv('FENG_GEMINI_PORT', previous);
    }
  });

  it('FENG_GEMINI_PORT 不是 1 到 65535 的整数时回到 18765，启动配置不带 PORT', async () => {
    const previous = process.env.FENG_GEMINI_PORT;
    const seen = [];
    // 只断言算出的端口，不真去占 18765。
    httpHook.capture = (port) => seen.push(port);
    const disk = createMemoryFs();
    try {
      process.env.FENG_GEMINI_PORT = 'abc';
      const service = await applyPluginWith(disk);
      expect(seen).toEqual([DEFAULT_PORT]);
      expect(service.connectorLaunch.env.PORT).toBeUndefined();
    } finally {
      httpHook.capture = null;
      restoreEnv('FENG_GEMINI_PORT', previous);
    }
  });

  it('给了插件目录时连接器入口按插件目录拼，三处都是同一个路径', async () => {
    const disk = createMemoryFs();
    const port = await pickPort();
    const service = await applyPlugin(disk, port);
    // 打包版服务端在 build/bundle 下，按 import.meta.url 推会落到包里没有的位置，只能按插件目录拼。
    const expected = join(pluginDir, 'connector', 'index.mjs');
    expect(service.connectorEntry).toBe(expected);
    expect(service.connectorLaunch.args[0]).toBe(expected);

    service.ctx.emit('gemini-bridge/command', { op: 'status', requestId: 'plugin-dir' });
    await waitUntil(
      () => reportedStates(service).some((state) => state.requestId === 'plugin-dir'),
      'status 命令回执',
    );
    const state = reportedStates(service).find((item) => item.requestId === 'plugin-dir');
    expect(state.connectorPath).toBe(expected);
  });

  it('端口被独立连接器占着时问它的 status，扩展连上后报已连接、host 是 connector', async () => {
    const disk = createMemoryFs();
    const port = await pickPort();
    const token = 'b'.repeat(64);
    await startConnector(port, token);
    // 连接器那份口令同步进插件的内存盘：插件拿它去问 /gemini-client。
    disk.files.set(tokenFile, token);
    const service = await applyPlugin(disk, port);

    await waitUntil(
      () => reportedStates(service).some((state) => state.host === 'connector'),
      '问到的连接器状态',
    );
    // 扩展还没连：问得到，但没连上。
    expect(reportedStates(service).at(-1)).toMatchObject({ connection: 'never' });

    const { ws } = await connectExtension({
      url: 'ws://127.0.0.1:' + port + '/gemini-bridge',
      token,
    });
    disposers.push(() => {
      try {
        ws.close();
      } catch {
        // 已经断了的连接，忽略。
      }
    });

    await waitUntil(
      () =>
        reportedStates(service).some(
          (state) => state.host === 'connector' && state.connection === 'connected',
        ),
      '连接器报扩展已连',
    );
    expect(reportedStates(service).at(-1)).toMatchObject({
      connection: 'connected',
      host: 'connector',
      extensionVersion: '1.0.0',
      problem: '',
    });

    // 设置页走的就是 status 命令：回执里也得带 host 和连接器入口。
    service.ctx.emit('gemini-bridge/command', { op: 'status', requestId: 'r1' });
    await waitUntil(
      () => reportedStates(service).some((state) => state.requestId === 'r1'),
      'status 命令回执',
    );
    const reply = reportedStates(service).find((state) => state.requestId === 'r1');
    expect(reply).toMatchObject({
      op: 'status',
      ok: true,
      connection: 'connected',
      host: 'connector',
    });
    expect(reply.connectorPath.replace(/\\/g, '/')).toMatch(/\/connector\/index\.mjs$/);
  });

  it('端口被别的程序占着、连接器不答时 host 为空，连接是 never', async () => {
    const disk = createMemoryFs();
    const port = await pickPort();
    // 一个不听 /gemini-client 的普通网页服务：端口有人占，但没人替扩展转交。
    const blocker = createHttpServer();
    await new Promise((resolve, reject) => {
      blocker.once('error', reject);
      blocker.listen(port, '127.0.0.1', resolve);
    });
    try {
      disk.files.set(tokenFile, 'a'.repeat(64));
      const service = await applyPlugin(disk, port);
      await waitUntil(() => service.status().bootstrapError !== '', '端口冲突状态');
      // 让探针问完一轮（没人答要等到探针超时）：一直没有人转交，host 一直是空的。
      await waitUntil(
        () => reportedStates(service).some((state) => state.problem === 'port-busy'),
        '端口被占状态',
        8000,
      );
      expect(reportedStates(service).every((state) => state.host === '')).toBe(true);
      const state = reportedStates(service).at(-1);
      // 端口被无关程序占着、又问不到独立连接器：报 port-busy，不是「还没检测到扩展」。
      expect(state).toMatchObject({ connection: 'never', host: '', problem: 'port-busy' });
      expect(isAbsolute(state.connectorPath)).toBe(true);
    } finally {
      for (const dispose of disposers.splice(0).reverse()) dispose();
      await new Promise((resolve) => blocker.close(resolve));
    }
  });

  it('端口被会答话的独立连接器占着时照旧报连接器的问题，不是 port-busy', async () => {
    const disk = createMemoryFs();
    const port = await pickPort();
    const token = 'c'.repeat(64);
    await startConnector(port, token);
    // 连接器那份口令同步进插件的内存盘：插件拿它去问 /gemini-client。
    disk.files.set(tokenFile, token);
    const service = await applyPlugin(disk, port);

    await waitUntil(
      () => reportedStates(service).some((state) => state.host === 'connector'),
      '问到的连接器状态',
    );
    const state = reportedStates(service).at(-1);
    // 连接器在转交：问题跟着它走（它报没连上、没别的毛病）。
    expect(state.host).toBe('connector');
    expect(state.problem).not.toBe('port-busy');
    expect(state.problem).toBe('');
  });
});
