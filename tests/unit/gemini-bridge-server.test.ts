import { Buffer } from 'node:buffer';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSocketServer } from 'ws';
import { afterAll, afterEach, describe, expect, it } from 'vitest';
import { createPluginCapabilities } from '../../apps/base/src/kernel/capabilities';

const PLUGIN_DIR = fileURLToPath(new URL('../../plugins/gemini-bridge/', import.meta.url));
const bridgeIndexUrl = new URL('../../plugins/gemini-bridge/server/index.mjs', import.meta.url)
  .href;
const connectorConfigUrl = new URL(
  '../../plugins/gemini-bridge/connector/config.mjs',
  import.meta.url,
).href;
/** 假连接器要报当前版本，否则会被插件当成旧连接器；动态导入避开 TS 对 .mjs 的声明检查。 */
const CONNECTOR_VERSION: string = (
  (await import(connectorConfigUrl)) as { CONNECTOR_VERSION: string }
).CONNECTOR_VERSION;

/** 插件数据目录：基座下发 resources.dataDir 时就是 <数据>/设置/插件数据/gemini-bridge。 */
function pluginDataDirOf(saveDir: string): string {
  return join(saveDir, '数据', '设置', '插件数据', 'gemini-bridge');
}

/** 共用口令文件的位置，和 connector/config.mjs 的 tokenPath 同一口径。 */
function tokenFileOf(saveDir: string): string {
  return join(saveDir, '.连接器', '口令');
}

/** 插件私有数据目录只用来放「连上过」标记，放系统临时目录，跑完删掉。 */
const DATA_DIR = mkdtempSync(join(tmpdir(), 'gemini-bridge-unit-'));
const tempDirs: string[] = [];

interface EventBus {
  readonly states: Record<string, unknown>[];
  readonly emit: (event: string, payload: Record<string, unknown>) => void;
  readonly on: (event: string, listener: (payload: Record<string, unknown>) => void) => () => void;
  readonly effect: (fn: () => (() => void) | void) => void;
  readonly send: (event: string, payload: Record<string, unknown>) => void;
}

function makeEventBus(): EventBus {
  const listeners = new Map<string, ((payload: Record<string, unknown>) => void)[]>();
  const states: Record<string, unknown>[] = [];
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
      fn();
    },
    send(event, payload) {
      for (const listener of [...(listeners.get(event) ?? [])]) listener(payload);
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

interface ConnectorSnapshot {
  readonly connected: boolean;
  readonly problem: string;
  readonly version: string;
  readonly connectorVersion: string;
}

interface FakeConnector {
  readonly port: number;
  setStatus(next: ConnectorSnapshot): void;
  close(): Promise<void>;
}

/** 扮独立连接器的 /gemini-client 状态口子，只答 status，不接扩展、不交题。 */
async function startFakeConnector(
  saveDir: string,
  initial: ConnectorSnapshot,
): Promise<FakeConnector> {
  const port = await pickPort();
  let status: ConnectorSnapshot = initial;
  const wss = new WebSocketServer({ host: '127.0.0.1', port });
  wss.on('connection', (ws) => {
    ws.on('message', (data) => {
      let frame: Record<string, unknown>;
      try {
        const text =
          typeof data === 'string'
            ? data
            : Array.isArray(data)
              ? Buffer.concat(data).toString('utf8')
              : Buffer.from(data as ArrayBuffer).toString('utf8');
        frame = JSON.parse(text) as Record<string, unknown>;
      } catch {
        return;
      }
      if (frame['op'] !== 'status') return;
      ws.send(JSON.stringify({ id: frame['id'], ok: true, data: status }));
    });
  });
  mkdirSync(join(saveDir, '.连接器'), { recursive: true });
  writeFileSync(tokenFileOf(saveDir), 'c'.repeat(64));
  return {
    port,
    setStatus(next) {
      status = next;
    },
    close() {
      return new Promise((resolve) => wss.close(() => resolve()));
    },
  };
}

interface Applied {
  readonly dispose: () => void;
  readonly harness: EventBus;
  readonly port: number;
  readonly saveDir: string;
}

let dispose: (() => void) | undefined;

async function applyPlugin(options: { port?: number; saveDir?: string } = {}): Promise<Applied> {
  const saveDir = options.saveDir ?? mkdtempSync(join(tmpdir(), 'gemini-bridge-save-'));
  tempDirs.push(saveDir);
  const port = options.port ?? (await pickPort());
  const mod = (await import(bridgeIndexUrl)) as {
    default: (ctx: unknown, resources: unknown) => () => void;
  };
  const provided = new Map<string, unknown>();
  const harness = makeEventBus();
  const stop = mod.default(makeCtx(harness), {
    pluginDir: PLUGIN_DIR,
    dataDir: pluginDataDirOf(saveDir),
    connectorPort: port,
    connectorSaveDir: saveDir,
    provide(name: string, value: unknown) {
      provided.set(name, value);
      return { dispose: () => undefined };
    },
  });
  dispose = stop;
  expect(provided.get('service')).toBeDefined();
  return { dispose: stop, harness, port, saveDir };
}

/** 状态事件里挑出 op=status 的回执；主动上报和命令回执都在里面。 */
function statusReceipts(harness: EventBus): Record<string, unknown>[] {
  return harness.states
    .map((s) => s['state'])
    .filter((r): r is Record<string, unknown> => typeof r === 'object' && r !== null)
    .filter((r) => r['op'] === 'status');
}

/** 发一条 status 命令，按 requestId 精确取回执，避开异步主动上报的干扰。 */
async function sendStatus(harness: EventBus, requestId: string): Promise<Record<string, unknown>> {
  harness.send('gemini-bridge/command', { op: 'status', requestId });
  // 探针是异步的：answerStatus 先问一圈再回执，等这条 requestId 的回执落地。
  const deadline = Date.now() + 5000;
  while (Date.now() <= deadline) {
    const found = statusReceipts(harness).filter((r) => r['requestId'] === requestId);
    if (found.length > 0) return found[found.length - 1]!;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error('没收到 status 回执：' + requestId);
}

/** 探针是异步的：轮询发 status，直到字段都合上。 */
async function waitStatus(
  harness: EventBus,
  fields: Record<string, unknown>,
  timeoutMs = 5000,
): Promise<Record<string, unknown>> {
  const deadline = Date.now() + timeoutMs;
  let n = 0;
  while (Date.now() <= deadline) {
    const receipt = await sendStatus(harness, 'poll-' + n++);
    if (Object.entries(fields).every(([key, value]) => receipt[key] === value)) return receipt;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error('等状态超时：' + JSON.stringify(fields));
}

/** 等「连上过」标记落盘，用于验证重启后仍认得。 */
async function waitConnectedFlag(timeoutMs = 2000): Promise<void> {
  const mod = (await import(bridgeIndexUrl)) as { CONNECTED_FILE: string };
  const file = join(DATA_DIR, mod.CONNECTED_FILE);
  const deadline = Date.now() + timeoutMs;
  while (Date.now() <= deadline) {
    if (existsSync(file)) return;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error('等连上标记落盘超时');
}

afterEach(() => {
  dispose?.();
  dispose = undefined;
  rmSync(DATA_DIR, { recursive: true, force: true, maxRetries: 3 });
  mkdirSync(DATA_DIR, { recursive: true });
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
  }
});

afterAll(() => {
  rmSync(DATA_DIR, { recursive: true, force: true, maxRetries: 3 });
});

describe('Gemini 桥接插件后端：连接器状态探针', () => {
  it('没人起连接器、端口空闲：never，问题为空，带启动配置', async () => {
    const { harness } = await applyPlugin();
    const receipt = await waitStatus(harness, { connection: 'never' });
    expect(receipt).toMatchObject({
      op: 'status',
      ok: true,
      problem: '',
      extensionVersion: '',
      host: '',
    });
    expect(receipt['connectorPath']).toBe(join(PLUGIN_DIR, 'connector', 'index.mjs'));
    expect(receipt['connectorLaunch']).toMatchObject({
      command: process.execPath,
      args: [join(PLUGIN_DIR, 'connector', 'index.mjs')],
    });
  });

  it('端口被别的程序占着：报 port-busy，不当成没装扩展', async () => {
    // 一个不答 /gemini-client 的 TCP 服务占着端口，探针连上就被断掉，问不到连接器。
    const blocker = createServer();
    blocker.on('connection', (socket) => socket.destroy());
    await new Promise<void>((resolve) => blocker.listen(0, '127.0.0.1', () => resolve()));
    const address = blocker.address();
    const port = typeof address === 'object' && address !== null ? address.port : 0;
    try {
      // 探针先读口令：没口令就按 no-token 处理、不去撞端口；
      // 先落盘口令，这轮探针才会真的去问连接器、认出端口被别的程序占着。
      const saveDir = mkdtempSync(join(tmpdir(), 'gemini-bridge-busy-'));
      mkdirSync(join(saveDir, '.连接器'), { recursive: true });
      writeFileSync(tokenFileOf(saveDir), 'c'.repeat(64));
      const { harness } = await applyPlugin({ port, saveDir });
      const receipt = await waitStatus(harness, { problem: 'port-busy' });
      expect(receipt['connection']).toBe('never');
      expect(receipt['host']).toBe('');
    } finally {
      await new Promise<void>((resolve) => blocker.close(() => resolve()));
    }
  });

  it('连接器在：问到连接状态、扩展版本和问题', async () => {
    const saveDir = mkdtempSync(join(tmpdir(), 'gemini-bridge-conn-'));
    const connector = await startFakeConnector(saveDir, {
      connected: true,
      problem: '',
      version: '2.0.0',
      connectorVersion: CONNECTOR_VERSION,
    });
    try {
      const { harness } = await applyPlugin({ port: connector.port, saveDir });
      const receipt = await waitStatus(harness, { connection: 'connected' });
      expect(receipt).toMatchObject({
        problem: '',
        extensionVersion: '2.0.0',
        host: 'connector',
      });
    } finally {
      await connector.close();
    }
  });

  it('连接器报的问题（没登录）透传给设置页', async () => {
    const saveDir = mkdtempSync(join(tmpdir(), 'gemini-bridge-conn-'));
    const connector = await startFakeConnector(saveDir, {
      connected: true,
      problem: 'not-logged-in',
      version: '2.0.0',
      connectorVersion: CONNECTOR_VERSION,
    });
    try {
      const { harness } = await applyPlugin({ port: connector.port, saveDir });
      const receipt = await waitStatus(harness, { problem: 'not-logged-in' });
      expect(receipt['connection']).toBe('connected');
    } finally {
      await connector.close();
    }
  });

  it('连接器下线：disconnected，重启后还认得', async () => {
    const saveDir = mkdtempSync(join(tmpdir(), 'gemini-bridge-conn-'));
    const connector = await startFakeConnector(saveDir, {
      connected: true,
      problem: '',
      version: '2.0.0',
      connectorVersion: CONNECTOR_VERSION,
    });
    try {
      const first = await applyPlugin({ port: connector.port, saveDir });
      await waitStatus(first.harness, { connection: 'connected' });
      await waitConnectedFlag();
      await connector.close();
      const gone = await waitStatus(first.harness, { connection: 'disconnected' });
      expect(gone['problem']).toBe('');
      first.dispose();

      const second = await applyPlugin({ port: connector.port, saveDir });
      const receipt = await waitStatus(second.harness, { connection: 'disconnected' });
      expect(receipt['host']).toBe('');
    } finally {
      await connector.close();
    }
  });

  it('连接器状态变化会主动上报，不用界面轮询', async () => {
    const saveDir = mkdtempSync(join(tmpdir(), 'gemini-bridge-conn-'));
    const connector = await startFakeConnector(saveDir, {
      connected: false,
      problem: '',
      version: '1.0.0',
      connectorVersion: CONNECTOR_VERSION,
    });
    try {
      const { harness } = await applyPlugin({ port: connector.port, saveDir });
      await waitStatus(harness, { connection: 'never' });
      connector.setStatus({
        connected: true,
        problem: '',
        version: '1.1.0',
        connectorVersion: CONNECTOR_VERSION,
      });
      const deadline = Date.now() + 5000;
      while (Date.now() <= deadline) {
        const active = statusReceipts(harness).filter((r) => r['requestId'] === '');
        if (
          active.some((r) => r['connection'] === 'connected' && r['extensionVersion'] === '1.1.0')
        ) {
          return;
        }
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      throw new Error('等主动上报超时');
    } finally {
      await connector.close();
    }
  });

  it('status 命令按 requestId 回当下状态', async () => {
    const { harness } = await applyPlugin();
    expect(await sendStatus(harness, 'req-status')).toMatchObject({
      requestId: 'req-status',
      op: 'status',
      ok: true,
    });
  });

  it('未知 op 回错误；ask / result 已不认识', async () => {
    const { harness } = await applyPlugin();
    for (const op of ['不知道', 'ask', 'result']) {
      harness.send('gemini-bridge/command', { op, requestId: 'req-' + op });
      expect(harness.states[harness.states.length - 1]?.['state']).toMatchObject({
        requestId: 'req-' + op,
        op,
        ok: false,
        error: expect.stringContaining('不认识的命令') as unknown,
      });
    }
  });
});

/** 引导文件位置的计算结果：目录和文件。 */
interface BootstrapPaths {
  readonly dir: string;
  readonly file: string;
}

interface BridgePathsModule {
  readonly bootstrapPaths: (extensionDir: string) => BootstrapPaths;
  readonly extensionDirOf: (dataDir: unknown, saveDir: string) => string;
}

describe('Gemini 桥接插件后端：扩展目录与引导文件位置', () => {
  it('扩展目录跟着风的数据文件夹走：设置/插件数据/gemini-bridge/扩展', async () => {
    const mod = (await import(bridgeIndexUrl)) as BridgePathsModule;
    // 第一参是风的数据文件夹根；扩展落在 <数据>/设置/插件数据/gemini-bridge/扩展。
    const dataFolder = join('/home/u', '数据');
    expect(mod.extensionDirOf(dataFolder, '/home/u/Documents/Gemini').replace(/\\/g, '/')).toBe(
      '/home/u/数据/设置/插件数据/gemini-bridge/扩展',
    );
    expect(mod.extensionDirOf('', '/home/u/Documents/Gemini').replace(/\\/g, '/')).toBe(
      '/home/u/Documents/Gemini/.扩展/gemini-bridge',
    );
  });

  it('引导文件落在插件数据目录里的扩展目录，不写在插件目录里', async () => {
    const mod = (await import(bridgeIndexUrl)) as BridgePathsModule;
    const extensionDir = join(pluginDataDirOf('/tmp/save'), '扩展');
    const paths = mod.bootstrapPaths(extensionDir);
    expect(paths.dir).toBe(join(extensionDir, 'src'));
    expect(paths.file).toBe(join(paths.dir, 'bootstrap.js'));
  });
});

describe('Gemini 桥接插件后端：回答与口令分家', () => {
  it('回答默认 我的/Gemini，口令/配对仍在 设置/插件数据/gemini-bridge', async () => {
    const cfg = (await import(connectorConfigUrl)) as {
      dataFolderMyGeminiDir: (folder: string) => string;
      dataFolderStateDir: (folder: string) => string;
      defaultSaveDir: (env: Record<string, string | undefined>) => string;
      defaultStateDir: (env: Record<string, string | undefined>) => string;
      tokenPath: (dir: string) => string;
    };
    const dataFolder = join('/home/u', '数据');
    const resolved = resolve(dataFolder);
    const slash = (text: string): string => text.replace(/\\/g, '/');
    expect(slash(cfg.dataFolderMyGeminiDir(dataFolder))).toBe('/home/u/数据/我的/Gemini');
    expect(slash(cfg.dataFolderStateDir(dataFolder))).toBe(
      '/home/u/数据/设置/插件数据/gemini-bridge',
    );
    expect(cfg.defaultSaveDir({ FENG_DATA_DIR: dataFolder })).toBe(
      cfg.dataFolderMyGeminiDir(resolved),
    );
    expect(cfg.defaultStateDir({ FENG_DATA_DIR: dataFolder })).toBe(
      cfg.dataFolderStateDir(resolved),
    );
    const token = cfg.tokenPath(cfg.defaultStateDir({ FENG_DATA_DIR: dataFolder }));
    expect(token).toBe(join(cfg.dataFolderStateDir(resolved), '.连接器', '口令'));
    expect(token).not.toContain('我的');
  });
});
