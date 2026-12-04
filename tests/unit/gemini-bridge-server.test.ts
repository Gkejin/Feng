import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSocket } from 'ws';
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import { createPluginCapabilities } from '../../apps/base/src/kernel/capabilities';

const PLUGIN_DIR = fileURLToPath(new URL('../../plugins/gemini-bridge/', import.meta.url));
const bridgeIndexUrl = new URL('../../plugins/gemini-bridge/server/index.mjs', import.meta.url)
  .href;
/** 插件数据目录：基座下发 resources.dataDir 时就是 <数据>/设置/插件数据/gemini-bridge。 */
function pluginDataDirOf(saveDir: string): string {
  return join(saveDir, '数据', '设置', '插件数据', 'gemini-bridge');
}
/** 引导文件落在插件数据目录里的扩展稳定目录（设置/插件数据/gemini-bridge/扩展）。 */
function bootstrapFileOf(saveDir: string): string {
  return join(pluginDataDirOf(saveDir), '扩展', 'src', 'bootstrap.js');
}
/** 当前用例的 saveDir：引导文件在它下面，读之前得知道是哪一个。 */
let currentSaveDir = '';
/** 插件私有数据目录只用来定 scope 边界，放系统临时目录，跑完删掉。 */
const DATA_DIR = mkdtempSync(join(tmpdir(), 'gemini-bridge-unit-'));
const tempDirs: string[] = [];

/** 插件事件总线的测试替身：ctx.on/emit/effect 按 Cordis 口径，状态事件留下来给命令测试断言。 */
interface EventBus {
  readonly states: Record<string, unknown>[];
  readonly emit: (event: string, payload: Record<string, unknown>) => void;
  readonly on: (event: string, listener: (payload: Record<string, unknown>) => void) => () => void;
  readonly effect: (fn: () => (() => void) | void) => void;
  readonly send: (event: string, payload: Record<string, unknown>) => void;
  readonly lastState: () => Record<string, unknown> | undefined;
}

function makeEventBus(): EventBus {
  const listeners = new Map<string, ((payload: Record<string, unknown>) => void)[]>();
  const states: Record<string, unknown>[] = [];
  const stops: (() => void)[] = [];
  return {
    states,
    emit(event, payload) {
      if (event.endsWith('/state')) states.push(payload);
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
    lastState() {
      return states[states.length - 1];
    },
  };
}

/** 服务端只拿 ctx.fs(scope)：夹具按基座同一口径造能力，pluginDir 指真实插件目录。 */
function makeCtx(bus: EventBus, pluginDir = PLUGIN_DIR): unknown {
  return {
    fs: createPluginCapabilities('gemini-bridge', { pluginDir, dataDir: DATA_DIR }).fs,
    on: bus.on,
    emit: bus.emit,
    effect: bus.effect,
  };
}

interface BridgeInfo {
  readonly url: string;
  readonly token: string;
}

interface BridgeResult {
  readonly status: 'queued' | 'running' | 'done' | 'failed';
  readonly step?: string;
  readonly answer?: string;
  readonly links?: string[];
  readonly error?: string;
}

interface BridgeService {
  readonly status: () => {
    readonly state: string;
    readonly port: number;
    readonly version: string;
    /** 引导文件写不出去时才出现，写成功时没有这个字段。 */
    readonly bootstrapError?: string;
  };
  readonly ask: (prompt: string, deepResearch?: boolean) => string;
  readonly result: (id: string) => BridgeResult;
}

interface Applied {
  readonly dispose: () => void;
  readonly service: BridgeService;
  readonly harness: EventBus;
  /** 这次注入的空闲端口：插件按固定端口监听，测试不碰本机真实连接器的 18765。 */
  readonly port: number;
  /** 这次注入的临时口令目录：口令文件和独立连接器共用一份，但测试不碰用户真实目录。 */
  readonly saveDir: string;
  /** 共用口令文件：引导文件里的口令应当就是这一份。 */
  readonly tokenFile: string;
}

/** 插件入口是 .mjs，类型手写一份：动态导入拿到的是 any，断言后不再到处漏成 any。 */
interface BridgeModule {
  readonly default: (ctx: unknown, resources: unknown) => () => void;
}

let dispose: (() => void) | undefined;
/** 当前用例的 service，waitForBootstrap 据此核对引导文件端口，避免旧用例晚到的写入串味。 */
let currentService: BridgeService | undefined;

/** 引导文件是监听回调里异步写的，等端口等于这次插件 status() 报的端口才返回。 */
async function waitForBootstrap(service?: BridgeService, timeoutMs = 5000): Promise<BridgeInfo> {
  const deadline = Date.now() + timeoutMs;
  const file = bootstrapFileOf(currentSaveDir);
  while (Date.now() <= deadline) {
    if (existsSync(file)) {
      try {
        const info = readBridge();
        const target = service ?? currentService;
        if (target !== undefined) {
          const statusPort = target.status().port;
          const filePort = Number(new URL(info.url).port);
          if (statusPort > 0 && filePort === statusPort) return info;
        } else {
          return info;
        }
      } catch {
        // 文件刚建出来还没写完，或端口尚未匹配，再等一轮。
      }
    }
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error('等引导文件超时');
}

/** 从引导文件里读出地址和口令，它是自.FENG_BRIDGE 赋值，不是 JSON。 */
function readBridge(): BridgeInfo {
  const text = readFileSync(bootstrapFileOf(currentSaveDir), 'utf8');
  const urlMatch = /url:\s*'([^']+)'/.exec(text);
  const tokenMatch = /token:\s*'([^']+)'/.exec(text);
  if (urlMatch === null || tokenMatch === null) {
    throw new Error('引导文件格式不对：读不出地址或口令');
  }
  const url = urlMatch[1];
  const token = tokenMatch[1];
  if (url === undefined || token === undefined) {
    throw new Error('引导文件格式不对：读不出地址或口令');
  }
  return { url, token };
}

/** 找一个当前空闲的端口：插件按固定端口监听，注入临时值，不去占本机真实连接器的 18765。 */
async function pickPort(): Promise<number> {
  const probe = createServer();
  await new Promise<void>((resolve, reject) => {
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', () => resolve());
  });
  const address = probe.address();
  const port = typeof address === 'object' && address !== null ? address.port : 0;
  await new Promise<void>((resolve) => probe.close(() => resolve()));
  return port;
}

/** 共用口令文件的位置，和 connector/config.mjs 的 tokenPath 同一口径。 */
function tokenFileOf(saveDir: string): string {
  return join(saveDir, '.连接器', '口令');
}

async function applyPlugin(
  pluginDir = PLUGIN_DIR,
  saveDir = mkdtempSync(join(tmpdir(), 'gemini-bridge-save-')),
): Promise<Applied> {
  tempDirs.push(saveDir);
  currentSaveDir = saveDir;
  const port = await pickPort();
  const tokenFile = tokenFileOf(saveDir);
  const mod = (await import(bridgeIndexUrl)) as BridgeModule;
  const provided = new Map<string, unknown>();
  const resources = {
    // 基座下发插件目录：引导文件的位置按它算，不按服务端文件所在位置算。
    pluginDir,
    // 基座下发的插件数据目录：扩展目录按它推（设置/插件数据/gemini-bridge/扩展）。
    dataDir: pluginDataDirOf(saveDir),
    // 固定端口和共用口令文件都经 resources 注入临时值，不碰本机 18765 和用户真实口令。
    connectorPort: port,
    connectorSaveDir: saveDir,
    provide(name: string, value: unknown) {
      provided.set(name, value);
      return { dispose: () => undefined };
    },
  };
  const harness = makeEventBus();
  const stop = mod.default(makeCtx(harness, pluginDir), resources);
  dispose = stop;
  const service = provided.get('service');
  if (typeof service !== 'object' || service === null) {
    throw new Error('插件没登记 service');
  }
  currentService = service as BridgeService;
  return { dispose: stop, service: currentService, harness, port, saveDir, tokenFile };
}

/** 引导文件里地址和口令是分开的，连接时把口令拼进查询串。 */
function connectUrl(bridge: BridgeInfo): string {
  return bridge.url + '?token=' + bridge.token;
}

interface Inbox {
  readonly frames: Record<string, unknown>[];
  readonly waiters: ((frame: Record<string, unknown>) => void)[];
}

/** 帧可能和 hello-ok 同批到达：统一缓冲，别让 once 监听把紧随的帧丢掉。 */
const inboxes = new WeakMap<WebSocket, Inbox>();

function connect(url: string): Promise<WebSocket> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url);
    inboxes.set(ws, { frames: [], waiters: [] });
    ws.on('message', (data) => {
      const box = inboxes.get(ws);
      if (box === undefined) return;
      const text = Buffer.isBuffer(data)
        ? data.toString('utf8')
        : Array.isArray(data)
          ? Buffer.concat(data).toString('utf8')
          : Buffer.from(data).toString('utf8');
      const frame = JSON.parse(text) as Record<string, unknown>;
      const waiter = box.waiters.shift();
      if (waiter === undefined) box.frames.push(frame);
      else waiter(frame);
    });
    ws.once('open', () => resolve(ws));
    ws.once('error', reject);
  });
}

function nextMessage(ws: WebSocket): Promise<Record<string, unknown>> {
  const box = inboxes.get(ws);
  if (box === undefined) throw new Error('连接没有收件箱');
  const frame = box.frames.shift();
  if (frame !== undefined) return Promise.resolve(frame);
  return new Promise((resolve) => box.waiters.push(resolve));
}

/** 连上并握完手，顺带把 hello-ok 收掉，后面帧就不会串。 */
async function hello(ws: WebSocket): Promise<void> {
  const ok = nextMessage(ws);
  ws.send(JSON.stringify({ type: 'hello', extensionId: 'ext-test', version: '1.2.3' }));
  expect(await ok).toEqual({ type: 'hello-ok' });
}

/** 等进度落地；帧是走网络过来的，发完就得轮询等一下。 */
async function waitStep(
  service: BridgeService,
  id: string,
  step: string,
  timeoutMs = 2000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() <= deadline) {
    if (service.result(id).step === step) return;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error('等进度超时：' + step + '，实际 ' + String(service.result(id).step));
}

/** 等某件题落地；断开这类异步流程靠真实定时器轮询。 */
async function waitResult(
  service: BridgeService,
  id: string,
  status: BridgeResult['status'],
  timeoutMs = 3000,
): Promise<BridgeResult> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() <= deadline) {
    const got = service.result(id);
    if (got.status === status) return got;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error('等结果超时：' + status + '，实际 ' + service.result(id).status);
}

afterEach(() => {
  vi.useRealTimers();
  dispose?.();
  dispose = undefined;
  currentService = undefined;
  // 引导文件在临时 saveDir 里，随 tempDirs 一起删；插件目录里的源码一个字都不动。
  currentSaveDir = '';
  // 私有数据目录会被插件写入「连上过」标记，每条用例前清空，互不串味。
  rmSync(DATA_DIR, { recursive: true, force: true, maxRetries: 3 });
  mkdirSync(DATA_DIR, { recursive: true });
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
  }
});

afterAll(() => {
  rmSync(DATA_DIR, { recursive: true, force: true, maxRetries: 3 });
});

describe('Gemini 桥接插件后端：连接与配对', () => {
  it('口令不对的连接被 4001 关掉', async () => {
    await applyPlugin();
    const { url } = await waitForBootstrap();
    const rejected = new URL(url);
    rejected.searchParams.set('token', '肯定不对的口令');
    const ws = await connect(rejected.toString());
    const closed = new Promise<number>((resolve) => ws.once('close', (code) => resolve(code)));
    expect(await closed).toBe(4001);
    ws.terminate();
  });

  it('路径不对的连接也被 4001 关掉', async () => {
    await applyPlugin();
    const { url, token } = await waitForBootstrap();
    const wrongPath = new URL(url);
    wrongPath.pathname = '/别的路径';
    wrongPath.searchParams.set('token', token);
    const ws = await connect(wrongPath.toString());
    const closed = new Promise<number>((resolve) => ws.once('close', (code) => resolve(code)));
    expect(await closed).toBe(4001);
    ws.terminate();
  });

  it('对上口令：hello 回 hello-ok、ping 回 pong，状态变已连接', async () => {
    const { service, port, tokenFile } = await applyPlugin();
    const bridge = await waitForBootstrap();
    expect(service.status()).toMatchObject({ state: '未连接', version: '' });
    // 端口固定注入多少就监听多少，不随机漂移；引导文件写的也是这个端口。
    expect(service.status().port).toBe(port);
    expect(new URL(bridge.url).port).toBe(String(port));
    // 口令和连接器共用同一份文件：引导文件里的口令就是临时口令文件的内容。
    expect(bridge.token).toBe(readFileSync(tokenFile, 'utf8').trim());
    expect(bridge.token).toMatch(/^[0-9a-f]{64}$/);

    const ws = await connect(connectUrl(bridge));
    ws.send(JSON.stringify({ type: 'hello', extensionId: 'ext-test', version: '1.2.3' }));
    expect(await nextMessage(ws)).toEqual({ type: 'hello-ok' });
    expect(service.status()).toMatchObject({ state: '已连接', version: '1.2.3' });

    ws.send(JSON.stringify({ type: 'ping' }));
    expect(await nextMessage(ws)).toEqual({ type: 'pong' });
    ws.terminate();
  });

  it('口令取连接器同一份文件：已有口令就沿用，不另生成', async () => {
    // 先按连接器的格式放一份口令进临时目录，插件应当原样沿用这一份。
    const shared = 'b'.repeat(64);
    const saveDir = mkdtempSync(join(tmpdir(), 'gemini-bridge-save-'));
    mkdirSync(join(saveDir, '.连接器'), { recursive: true });
    writeFileSync(tokenFileOf(saveDir), shared);
    const { service, port } = await applyPlugin(PLUGIN_DIR, saveDir);
    const bridge = await waitForBootstrap();
    expect(bridge.token).toBe(shared);
    expect(readFileSync(tokenFileOf(saveDir), 'utf8').trim()).toBe(shared);
    expect(new URL(bridge.url).port).toBe(String(port));
    expect(service.status().port).toBe(port);
  });

  it('引导文件写不出去时状态里报出来，不静默吞掉', async () => {
    // 扩展目录的位置被一个同名文件占住：建不出 扩展/src，写盘必然失败。
    const saveDir = mkdtempSync(join(tmpdir(), 'gemini-bridge-blocked-'));
    tempDirs.push(saveDir);
    mkdirSync(pluginDataDirOf(saveDir), { recursive: true });
    writeFileSync(join(pluginDataDirOf(saveDir), '扩展'), '占位');
    const { service } = await applyPlugin(PLUGIN_DIR, saveDir);
    const deadline = Date.now() + 5000;
    let failed = service.status().bootstrapError;
    while (failed === undefined) {
      if (Date.now() > deadline) throw new Error('等写入失败报告超时');
      await new Promise((resolve) => setTimeout(resolve, 50));
      failed = service.status().bootstrapError;
    }
    expect(failed).toContain('gemini-bridge');
  });

  it('卸载后端口不再监听，重复卸载不出错', async () => {
    const { dispose } = await applyPlugin();
    const bridge = await waitForBootstrap();
    dispose();
    dispose();
    await expect(connect(connectUrl(bridge))).rejects.toBeTruthy();
  });
});

describe('Gemini 桥接插件后端：交题队列', () => {
  it('没连上也照排队，连上后一次只发一件，回答落地才发下一件', async () => {
    const { service } = await applyPlugin();
    const first = service.ask('第一题', false);
    const second = service.ask('第二题', true);
    expect(first).not.toBe(second);
    expect(service.result(first)).toEqual({
      status: 'queued',
      step: '等 Chrome 里的扩展连上',
    });
    expect(service.result(second)).toEqual({
      status: 'queued',
      step: '等 Chrome 里的扩展连上',
    });

    const bridge = await waitForBootstrap();
    const ws = await connect(connectUrl(bridge));
    await hello(ws);

    const ask1 = nextMessage(ws);
    expect(await ask1).toEqual({
      type: 'ask',
      id: first,
      prompt: '第一题',
      deepResearch: false,
    });
    // 第一件还在跑，第二件不能发出去。
    expect(service.result(first).status).toBe('running');
    expect(service.result(second)).toEqual({
      status: 'queued',
      step: '等 Chrome 里的扩展连上',
    });

    ws.send(JSON.stringify({ type: 'progress', id: first, step: '正在写' }));
    await waitStep(service, first, '正在写');

    const ask2 = nextMessage(ws);
    ws.send(
      JSON.stringify({
        type: 'answer',
        id: first,
        text: '第一题回答',
        links: ['https://example.com/a'],
      }),
    );
    expect(await ask2).toEqual({
      type: 'ask',
      id: second,
      prompt: '第二题',
      deepResearch: true,
    });
    expect(service.result(first)).toEqual({
      status: 'done',
      answer: '第一题回答',
      links: ['https://example.com/a'],
    });
    expect(service.result(second).status).toBe('running');

    ws.send(JSON.stringify({ type: 'answer', id: second, text: '第二题回答', links: [] }));
    expect(await waitResult(service, second, 'done')).toEqual({
      status: 'done',
      answer: '第二题回答',
      links: [],
    });
    ws.terminate();
  });

  it('扩展中途断开：正在跑的记 failed，不重发', async () => {
    const { service } = await applyPlugin();
    const bridge = await waitForBootstrap();
    const ws = await connect(connectUrl(bridge));
    await hello(ws);

    const id = service.ask('跑到一半');
    expect(await nextMessage(ws)).toEqual({
      type: 'ask',
      id,
      prompt: '跑到一半',
      deepResearch: false,
    });
    ws.terminate();

    expect(await waitResult(service, id, 'failed')).toEqual({
      status: 'failed',
      error: '扩展断开了',
    });
    // 再连上也不会把这件重发一遍。
    const again = await connect(connectUrl(bridge));
    await hello(again);
    expect(service.result(id).status).toBe('failed');
    again.terminate();
  });

  it('单件超时：普通 5 分钟、深度研究 30 分钟后记 timeout', async () => {
    const { service } = await applyPlugin();
    const bridge = await waitForBootstrap();
    const ws = await connect(connectUrl(bridge));
    await hello(ws);

    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const normal = nextMessage(ws);
      const id = service.ask('慢题');
      expect(await normal).toEqual({
        type: 'ask',
        id,
        prompt: '慢题',
        deepResearch: false,
      });
      vi.advanceTimersByTime(5 * 60 * 1000 - 1);
      expect(service.result(id).status).toBe('running');
      vi.advanceTimersByTime(1);
      expect(service.result(id)).toEqual({ status: 'failed', error: 'timeout' });

      const deep = nextMessage(ws);
      const deepId = service.ask('深题', true);
      expect(await deep).toEqual({
        type: 'ask',
        id: deepId,
        prompt: '深题',
        deepResearch: true,
      });
      vi.advanceTimersByTime(30 * 60 * 1000 - 1);
      expect(service.result(deepId).status).toBe('running');
      vi.advanceTimersByTime(1);
      expect(service.result(deepId)).toEqual({ status: 'failed', error: 'timeout' });
    } finally {
      vi.useRealTimers();
      ws.terminate();
    }
  });

  it('卸载时清掉定时器并拒掉排队的题', async () => {
    const { service, dispose } = await applyPlugin();
    const id = service.ask('没人接的题');
    expect(service.result(id).status).toBe('queued');
    dispose();
    expect(service.result(id)).toEqual({ status: 'failed', error: '插件已卸载' });
  });
});

describe('Gemini 桥接插件后端：接外壳命令', () => {
  it('ask 命令排上队，回执状态里有编号', async () => {
    const { harness } = await applyPlugin();
    harness.send('gemini-bridge/command', {
      type: 'gemini',
      op: 'ask',
      prompt: '问一句',
      deepResearch: false,
      requestId: 'req-ask',
    });
    const state = harness.lastState();
    expect(state).toBeDefined();
    expect(state?.['type']).toBe('gemini-bridge/state');
    expect(state?.['pluginId']).toBe('gemini-bridge');
    const receipt = state?.['state'];
    expect(receipt).toMatchObject({ requestId: 'req-ask', op: 'ask', status: 'queued', ok: true });
    expect(typeof (receipt as Record<string, unknown>)['id']).toBe('string');
  });

  it('result 命令按编号取到 queued', async () => {
    const { harness } = await applyPlugin();
    harness.send('gemini-bridge/command', { op: 'ask', prompt: '问一句', requestId: 'req-1' });
    const askReceipt = harness.lastState()?.['state'] as Record<string, unknown>;
    const id = askReceipt['id'];
    harness.send('gemini-bridge/command', { op: 'result', id, requestId: 'req-2' });
    const state = harness.lastState();
    const receipt = state?.['state'];
    expect(receipt).toMatchObject({
      requestId: 'req-2',
      op: 'result',
      id,
      status: 'queued',
      ok: true,
    });
  });

  it('未知 op 回错误', async () => {
    const { harness } = await applyPlugin();
    harness.send('gemini-bridge/command', { op: '不知道', requestId: 'req-bad' });
    expect(harness.lastState()?.['state']).toMatchObject({
      requestId: 'req-bad',
      op: '不知道',
      ok: false,
      error: expect.stringContaining('不认识的命令') as unknown,
    });
  });
});

/** 状态事件里挑出 op=status 的回执；主动上报和命令回执都在里面。 */
function statusReceipts(harness: EventBus): Record<string, unknown>[] {
  return harness.states
    .map((s) => s['state'])
    .filter((r): r is Record<string, unknown> => typeof r === 'object' && r !== null)
    .filter((r) => r['op'] === 'status');
}

/** 发一条 status 命令，按 requestId 精确取回执，避开异步主动上报的干扰。 */
function sendStatus(harness: EventBus, requestId: string): Record<string, unknown> {
  harness.send('gemini-bridge/command', { op: 'status', requestId });
  const found = statusReceipts(harness).filter((r) => r['requestId'] === requestId);
  if (found.length === 0) throw new Error('没收到 status 回执：' + requestId);
  return found[found.length - 1]!;
}

/** 等异步读盘/写盘落地后的状态值。 */
async function waitStatus(
  harness: EventBus,
  connection: string,
  timeoutMs = 2000,
): Promise<Record<string, unknown>> {
  const deadline = Date.now() + timeoutMs;
  let n = 0;
  while (Date.now() <= deadline) {
    const receipt = sendStatus(harness, 'poll-' + n++);
    if (receipt['connection'] === connection) return receipt;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error('等状态超时：' + connection);
}

/** 等「连上过」标记落盘，用于验证重启后仍认得。 */
async function waitConnectedFlag(timeoutMs = 2000): Promise<void> {
  const mod = (await import(bridgeIndexUrl)) as {
    CONNECTED_FILE: string;
  };
  const file = join(DATA_DIR, mod.CONNECTED_FILE);
  const deadline = Date.now() + timeoutMs;
  while (Date.now() <= deadline) {
    if (existsSync(file)) return;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error('等连上标记落盘超时');
}

describe('Gemini 桥接插件后端：设置页连接状态', () => {
  it('status：从没连过回 never', async () => {
    const { harness } = await applyPlugin();
    expect(sendStatus(harness, 's-never')).toMatchObject({
      requestId: 's-never',
      op: 'status',
      ok: true,
      connection: 'never',
      problem: '',
    });
    expect(typeof sendStatus(harness, 's-ver')['extensionVersion']).toBe('string');
  });

  it('status：假扩展连上回 connected，并记下扩展版本', async () => {
    const { harness } = await applyPlugin();
    const bridge = await waitForBootstrap();
    const ws = await connect(connectUrl(bridge));
    await hello(ws);
    expect(sendStatus(harness, 's-on')).toMatchObject({
      op: 'status',
      ok: true,
      connection: 'connected',
      problem: '',
      extensionVersion: '1.2.3',
    });
    ws.terminate();
  });

  it('status：连过又断开回 disconnected，重启后还认得', async () => {
    const first = await applyPlugin();
    const bridge = await waitForBootstrap();
    const ws = await connect(connectUrl(bridge));
    await hello(ws);
    await waitConnectedFlag();
    ws.terminate();
    first.dispose();

    const second = await applyPlugin();
    const receipt = await waitStatus(second.harness, 'disconnected');
    expect(receipt['problem']).toBe('');
    expect(receipt['op']).toBe('status');
  });

  it('status：交题回 not-logged-in 后 problem 为 not-logged-in，成功回答后清空', async () => {
    const { harness, service } = await applyPlugin();
    const bridge = await waitForBootstrap();
    const ws = await connect(connectUrl(bridge));
    await hello(ws);

    const id = service.ask('没登录的题');
    await nextMessage(ws);
    ws.send(JSON.stringify({ type: 'error', id, reason: 'not-logged-in' }));
    expect(await waitResult(service, id, 'failed')).toEqual({
      status: 'failed',
      error: 'not-logged-in',
    });
    expect(sendStatus(harness, 's-problem')['problem']).toBe('not-logged-in');

    const id2 = service.ask('登录后的题');
    await nextMessage(ws);
    ws.send(JSON.stringify({ type: 'answer', id: id2, text: '好了', links: [] }));
    expect(await waitResult(service, id2, 'done')).toEqual({
      status: 'done',
      answer: '好了',
      links: [],
    });
    expect(sendStatus(harness, 's-clear')['problem']).toBe('');
    ws.terminate();
  });

  it('status：page-changed / no-page 归为 page-error', async () => {
    const { harness, service } = await applyPlugin();
    const bridge = await waitForBootstrap();
    const ws = await connect(connectUrl(bridge));
    await hello(ws);
    for (const reason of ['page-changed', 'no-page']) {
      const id = service.ask('题-' + reason);
      await nextMessage(ws);
      ws.send(JSON.stringify({ type: 'error', id, reason }));
      await waitResult(service, id, 'failed');
      expect(sendStatus(harness, 's-' + reason)['problem']).toBe('page-error');
    }
    ws.terminate();
  });

  it('status：连接状态和 problem 变化时主动发事件', async () => {
    const { harness, service } = await applyPlugin();
    const bridge = await waitForBootstrap();
    const before = statusReceipts(harness).length;

    const ws = await connect(connectUrl(bridge));
    await hello(ws);
    const connected = statusReceipts(harness);
    expect(connected.length).toBeGreaterThan(before);
    expect(connected[connected.length - 1]).toMatchObject({
      op: 'status',
      ok: true,
      connection: 'connected',
      problem: '',
    });

    const id = service.ask('触发问题');
    await nextMessage(ws);
    ws.send(JSON.stringify({ type: 'error', id, reason: 'not-logged-in' }));
    await waitResult(service, id, 'failed');
    const withProblem = statusReceipts(harness);
    expect(withProblem[withProblem.length - 1]).toMatchObject({
      op: 'status',
      connection: 'connected',
      problem: 'not-logged-in',
    });

    ws.terminate();
    await new Promise((resolve) => setTimeout(resolve, 50));
    const afterDrop = statusReceipts(harness);
    expect(afterDrop[afterDrop.length - 1]).toMatchObject({
      op: 'status',
      connection: 'disconnected',
      problem: 'not-logged-in',
    });
  });
});

/** 引导文件位置的计算结果：目录和文件。 */
interface BootstrapPaths {
  readonly dir: string;
  readonly file: string;
}

/** 路径计算函数：换版时「程序」被换掉也不该影响它们的结果。 */
interface BridgePathsModule {
  readonly bootstrapPaths: (extensionDir: string) => BootstrapPaths;
  readonly extensionDirOf: (dataDir: unknown, saveDir: string) => string;
}

async function bridgePathsModule(): Promise<BridgePathsModule> {
  return (await import(bridgeIndexUrl)) as BridgePathsModule;
}

async function bootstrapPathsOf(extensionDir: string): Promise<BootstrapPaths> {
  const mod = await bridgePathsModule();
  return mod.bootstrapPaths(extensionDir);
}

describe('Gemini 桥接插件后端：扩展目录与引导文件位置', () => {
  it('扩展目录跟着插件数据目录走：设置/插件数据/gemini-bridge/扩展', async () => {
    const mod = await bridgePathsModule();
    const dataDir = join('/home/u', '数据', '设置', '插件数据', 'gemini-bridge');
    expect(mod.extensionDirOf(dataDir, '/home/u/Documents/Gemini').replace(/\\/g, '/')).toBe(
      '/home/u/数据/设置/插件数据/gemini-bridge/扩展',
    );
    // 没有数据目录（只给口令目录）时回落到口令旁边，和连接器同一口径。
    expect(mod.extensionDirOf('', '/home/u/Documents/Gemini').replace(/\\/g, '/')).toBe(
      '/home/u/Documents/Gemini/.扩展/gemini-bridge',
    );
  });

  it('引导文件落在插件数据目录里的扩展目录，不写在插件目录里', async () => {
    const saveDir = mkdtempSync(join(tmpdir(), 'gemini-bridge-save-'));
    tempDirs.push(saveDir);
    const paths = await bootstrapPathsOf(join(pluginDataDirOf(saveDir), '扩展'));
    expect(paths.dir).toBe(join(pluginDataDirOf(saveDir), '扩展', 'src'));
    expect(paths.file).toBe(join(paths.dir, 'bootstrap.js'));

    // 真跑一遍：引导文件确实落在算出来的这个位置。
    await applyPlugin(PLUGIN_DIR, saveDir);
    await waitForBootstrap();
    expect(existsSync(paths.file)).toBe(true);
  });

  it('换版换了「程序」也不影响位置：结果只由扩展目录定', async () => {
    const extensionDir = join('/home/u', '数据', '设置', '插件数据', 'gemini-bridge', '扩展');
    const first = await bootstrapPathsOf(extensionDir);
    const second = await bootstrapPathsOf(extensionDir);
    expect(second).toEqual(first);
    expect(first.file).toBe(join(extensionDir, 'src', 'bootstrap.js'));
  });
});
