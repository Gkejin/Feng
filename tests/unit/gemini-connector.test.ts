import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSocket, WebSocketServer } from 'ws';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

const CONNECTOR_DIR_URL = new URL('../../plugins/gemini-bridge/connector/', import.meta.url).href;
const INDEX_FILE = fileURLToPath(
  new URL('../../plugins/gemini-bridge/connector/index.mjs', import.meta.url),
);

interface IndexModule {
  readonly resolveConnectorEnv: (env?: Record<string, string | undefined>) => {
    env: Record<string, string | undefined>;
    dataFolder: string | undefined;
  };
  readonly fallbackNotice: (stateDir: string) => string;
}

interface ConfigModule {
  readonly DEFAULT_PORT: number;
  readonly DEFAULT_MAX_TABS: number;
  readonly CONNECTOR_VERSION: string;
  readonly DEFAULT_SAVE_DIR: string;
  readonly REJECT_CLOSE_CODE: number;
  readonly NOT_CONNECTED_ERROR: string;
  readonly loadOrCreateToken: (saveDir: string) => string;
  readonly tokenPath: (saveDir: string) => string;
  readonly parseConfig: (
    argv?: string[],
    env?: Record<string, string | undefined>,
  ) => { extensionDir: string; saveDir: string; stateDir: string; port: number; maxTabs: number };
  readonly writeBootstrap: (extensionDir: string, port: number, token: string) => string;
  readonly extensionHomeDir: (saveDir: string) => string;
  readonly dataFolderExtensionDir: (dataFolder: string) => string;
  readonly dataFolderStateDir: (dataFolder: string) => string;
  readonly dataFolderMyGeminiDir: (dataFolder: string) => string;
  readonly defaultStateDir: (
    env?: Record<string, string | undefined>,
    options?: { execPath?: string; connectorDir?: string },
  ) => string;
  readonly findDataFolder: (
    env?: Record<string, string | undefined>,
    options?: { execPath?: string; connectorDir?: string },
  ) => string | undefined;
  readonly syncExtension: (sourceDir: string, targetDir: string) => { dir: string; copied: number };
}

interface BridgeLike {
  readonly ask: (prompt: string, deepResearch?: boolean, site?: string) => Record<string, unknown>;
  readonly result: (id: string) => Record<string, unknown>;
  readonly wait: (id: string, maxWaitMs?: number) => Promise<Record<string, unknown>>;
  readonly planAction: (id: string, action: string, feedback?: string) => Record<string, unknown>;
  readonly isConnected: () => boolean;
  readonly status: (withConnectorVersion?: boolean) => Record<string, unknown>;
  readonly maxTabs: () => number;
  readonly close: () => Promise<void>;
}

interface BridgeModule {
  readonly createBridge: (options: {
    port: number;
    extensionDir: string;
    saveDir: string;
    token: string;
    maxTabs?: number;
    writePairing?: boolean;
    /** 题号前缀：默认每次启动随机，单测给空串让题号就是 1、2、3。 */
    session?: string;
  }) => Promise<BridgeLike>;
}

let cfg: ConfigModule;
let bridgeMod: BridgeModule;
let idx: IndexModule;
const tempDirs: string[] = [];
const bridges: BridgeLike[] = [];

beforeAll(async () => {
  const loaded = await Promise.all([
    import(CONNECTOR_DIR_URL + 'config.mjs') as Promise<ConfigModule>,
    import(CONNECTOR_DIR_URL + 'bridge.mjs') as Promise<BridgeModule>,
    import(CONNECTOR_DIR_URL + 'index.mjs') as Promise<IndexModule>,
  ]);
  cfg = loaded[0];
  bridgeMod = loaded[1];
  idx = loaded[2];
});

afterEach(async () => {
  for (const bridge of bridges.splice(0)) await bridge.close();
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
  }
});

function makeTemp(): string {
  const dir = mkdtempSync(join(tmpdir(), 'gemini-connector-'));
  tempDirs.push(dir);
  return dir;
}

async function freePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
  const address = server.address();
  if (address === null || typeof address === 'string') throw new Error('没拿到空闲端口');
  const port = address.port;
  await new Promise<void>((ok) => server.close(() => ok()));
  return port;
}

/** 摆一份浏览器用户配置：某个用户配置文件夹里记着这条扩展加载路径（Chrome 记在 Secure Preferences）。 */
function writeBrowserConfig(
  localAppData: string,
  extensionPath: string,
  options: { browser?: string; profile?: string; file?: string } = {},
): void {
  const dir = join(
    localAppData,
    options.browser ?? join('Google', 'Chrome', 'User Data'),
    options.profile ?? 'Default',
  );
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    join(dir, options.file ?? 'Secure Preferences'),
    JSON.stringify({
      extensions: { settings: { abcdefghijklmnop: { path: extensionPath, state: 1 } } },
    }),
  );
}

function sleep(ms: number): Promise<void> {
  return new Promise((ok) => setTimeout(ok, ms));
}

function pad(value: number): string {
  return String(value).padStart(2, '0');
}

interface Inbox {
  frames: Record<string, unknown>[];
  waiters: ((frame: Record<string, unknown>) => void)[];
}

const inboxes = new WeakMap<WebSocket, Inbox>();

function connect(url: string, headers?: Record<string, string>): Promise<WebSocket> {
  return new Promise((resolveWs, rejectWs) => {
    const ws = new WebSocket(url, headers === undefined ? undefined : { headers });
    inboxes.set(ws, { frames: [], waiters: [] });
    ws.on('message', (data) => {
      const box = inboxes.get(ws);
      if (box === undefined) return;
      const text = Buffer.isBuffer(data)
        ? data.toString('utf8')
        : Array.isArray(data)
          ? Buffer.concat(data).toString('utf8')
          : Buffer.from(data).toString('utf8');
      let frame: Record<string, unknown>;
      try {
        frame = JSON.parse(text) as Record<string, unknown>;
      } catch {
        return;
      }
      const waiter = box.waiters.shift();
      if (waiter === undefined) box.frames.push(frame);
      else waiter(frame);
    });
    ws.once('open', () => resolveWs(ws));
    ws.once('error', rejectWs);
  });
}

function next(ws: WebSocket): Promise<Record<string, unknown>> {
  const box = inboxes.get(ws);
  if (box === undefined) throw new Error('连接没有待读消息的队列');
  const frame = box.frames.shift();
  if (frame !== undefined) return Promise.resolve(frame);
  return new Promise((resolveFrame) => box.waiters.push(resolveFrame));
}

async function hello(ws: WebSocket): Promise<void> {
  const ok = next(ws);
  ws.send(JSON.stringify({ type: 'hello', extensionId: 'ext-test', version: '1.0.0' }));
  expect(await ok).toEqual({ type: 'hello-ok' });
}

async function waitFrame(
  ws: WebSocket,
  predicate: (frame: Record<string, unknown>) => boolean,
  timeoutMs = 3000,
): Promise<Record<string, unknown>> {
  const box = inboxes.get(ws);
  if (box === undefined) throw new Error('连接没有待读消息的队列');
  const deadline = Date.now() + timeoutMs;
  while (Date.now() <= deadline) {
    const at = box.frames.findIndex(predicate);
    if (at >= 0) {
      const found = box.frames.splice(at, 1)[0];
      if (found !== undefined) return found;
    }
    await sleep(20);
  }
  throw new Error('等帧超时');
}

async function waitStatus(
  bridge: BridgeLike,
  id: string,
  status: string,
  timeoutMs = 3000,
): Promise<Record<string, unknown>> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() <= deadline) {
    const got = bridge.result(id);
    if (got['status'] === status) return got;
    await sleep(20);
  }
  throw new Error('等结果超时：' + status + '，实际 ' + String(bridge.result(id)['status']));
}

async function waitStep(
  bridge: BridgeLike,
  id: string,
  step: string,
  timeoutMs = 3000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() <= deadline) {
    if (bridge.result(id)['step'] === step) return;
    await sleep(20);
  }
  throw new Error('等进度超时：' + step + '，实际 ' + String(bridge.result(id)['step']));
}

function firstText(result: unknown): string {
  const record = result as { content?: unknown };
  const content = Array.isArray(record.content) ? record.content : [];
  const first = content[0] as { type?: unknown; text?: unknown } | undefined;
  if (first?.type !== 'text' || typeof first.text !== 'string') {
    throw new Error('没有文本回执');
  }
  return first.text;
}

function closeCode(ws: WebSocket): Promise<number> {
  return new Promise((resolveCode) => ws.once('close', (code) => resolveCode(code)));
}

function readBootstrap(extensionDir: string): { url: string; token: string } {
  const text = readFileSync(join(extensionDir, 'src', 'bootstrap.js'), 'utf8');
  const url = /url:\s*'([^']+)'/.exec(text);
  const token = /token:\s*'([^']+)'/.exec(text);
  if (url === null || token === null || url[1] === undefined || token[1] === undefined) {
    throw new Error('引导文件格式不对');
  }
  return { url: url[1], token: token[1] };
}

async function makeBridge(port?: number, maxTabs?: number) {
  const root = makeTemp();
  const extensionDir = join(root, 'extension');
  const saveDir = join(root, 'save');
  const actualPort = port ?? (await freePort());
  const token = cfg.loadOrCreateToken(saveDir);
  const bridge = await bridgeMod.createBridge({
    port: actualPort,
    extensionDir,
    saveDir,
    token,
    // 单测跑在临时端口上；写配对默认只给占住 18765 的那个连接器，这里显式打开。
    writePairing: true,
    // 题号不带随机前缀，断言里直接写 1、2、3；默认前缀另有一例专门验。
    session: '',
    ...(maxTabs === undefined ? {} : { maxTabs }),
  });
  bridges.push(bridge);
  return { root, extensionDir, saveDir, token, port: actualPort, bridge };
}

describe('Gemini 连接器：参数与配对', () => {
  it('命令行和同名环境变量都认，默认端口 18765', () => {
    const defaults = cfg.parseConfig([], {});
    expect(defaults.port).toBe(cfg.DEFAULT_PORT);
    expect(defaults.maxTabs).toBe(cfg.DEFAULT_MAX_TABS);
    expect(cfg.DEFAULT_MAX_TABS).toBe(3);
    // 没带 FENG_DATA_DIR 也照风的办法找数据文件夹；找不到才回老地方。
    const dataFolder = cfg.findDataFolder({});
    expect(defaults.saveDir).toBe(
      dataFolder === undefined ? cfg.DEFAULT_SAVE_DIR : cfg.dataFolderMyGeminiDir(dataFolder),
    );
    expect(defaults.stateDir).toBe(
      dataFolder === undefined ? cfg.DEFAULT_SAVE_DIR : cfg.dataFolderStateDir(dataFolder),
    );
    expect(defaults.extensionDir).toBe(
      dataFolder === undefined
        ? cfg.extensionHomeDir(defaults.saveDir)
        : cfg.dataFolderExtensionDir(dataFolder),
    );

    const root = makeTemp();
    const extensionDir = join(root, 'ext');
    const saveDir = join(root, 'save');
    expect(
      cfg.parseConfig(
        ['--extension-dir', extensionDir, '--save-dir', saveDir, '--port', '19999'],
        {},
      ),
    ).toEqual({
      extensionDir: resolve(extensionDir),
      saveDir: resolve(saveDir),
      stateDir: resolve(saveDir),
      port: 19999,
      maxTabs: 3,
      autoBrowser: true,
      portFixed: true,
    });
    expect(
      cfg.parseConfig([], {
        EXTENSION_DIR: extensionDir,
        SAVE_DIR: saveDir,
        PORT: '19998',
      }),
    ).toEqual({
      extensionDir: resolve(extensionDir),
      saveDir: resolve(saveDir),
      stateDir: resolve(saveDir),
      port: 19998,
      maxTabs: 3,
      autoBrowser: true,
      portFixed: true,
    });
  });

  it('扩展目录的三种来源：命令行优先，其次风的数据文件夹，最后口令旁边', () => {
    const root = makeTemp();
    const dataFolder = join(root, '数据');
    const saveDir = join(root, 'save');

    // 一、命令行 --extension-dir 最优先，同时有 FENG_DATA_DIR 也照它。
    const fromArg = cfg.parseConfig(['--extension-dir', join(root, 'ext')], {
      FENG_DATA_DIR: dataFolder,
    });
    expect(fromArg.extensionDir).toBe(resolve(join(root, 'ext')));

    // 二、没给命令行时按风的数据文件夹推：<数据>/设置/插件数据/gemini-bridge/扩展。
    const fromData = cfg.parseConfig([], { FENG_DATA_DIR: dataFolder });
    expect(fromData.extensionDir.replace(/\\/g, '/')).toBe(
      join(dataFolder, '设置', '插件数据', 'gemini-bridge', '扩展').replace(/\\/g, '/'),
    );
    expect(cfg.dataFolderExtensionDir(resolve(dataFolder))).toBe(fromData.extensionDir);
    // 环境变量是空白等于没给，走同一套自动寻找。
    expect(cfg.parseConfig([], { FENG_DATA_DIR: '   ' })).toEqual(cfg.parseConfig([], {}));
    // 带 FENG_DATA_DIR 时回答进 我的/Gemini，口令、配对进 设置/插件数据，和风自己起的一致。
    const fromEnv = cfg.parseConfig([], { FENG_DATA_DIR: dataFolder });
    expect(fromEnv.saveDir).toBe(cfg.dataFolderMyGeminiDir(resolve(dataFolder)));
    expect(fromEnv.stateDir).toBe(cfg.dataFolderStateDir(resolve(dataFolder)));
    expect(cfg.tokenPath(fromEnv.stateDir)).toBe(
      join(cfg.dataFolderStateDir(resolve(dataFolder)), '.连接器', '口令'),
    );

    // 三、显式 --save-dir 只改落盘；扩展仍优先跟数据文件夹，找不到数据文件夹才跟口令走。
    const found = cfg.findDataFolder({});
    const explicit = cfg.parseConfig(['--save-dir', saveDir], {});
    expect(explicit.saveDir).toBe(resolve(saveDir));
    // 显式 --save-dir 时口令也跟着它走（老行为），回答和口令都在这个目录。
    expect(explicit.stateDir).toBe(resolve(saveDir));
    expect(explicit.extensionDir).toBe(
      found === undefined
        ? cfg.extensionHomeDir(resolve(saveDir))
        : cfg.dataFolderExtensionDir(found),
    );
    expect(cfg.extensionHomeDir(resolve(saveDir)).replace(/\\/g, '/')).toMatch(
      /\.扩展\/gemini-bridge$/,
    );
  });

  it('照风的办法找数据文件夹：程序旁边、exe 旁边、开发目录，找不到才回落', () => {
    const portable = makeTemp();
    mkdirSync(join(portable, '程序'), { recursive: true });
    mkdirSync(join(portable, '数据'), { recursive: true });
    expect(
      cfg.findDataFolder(
        {},
        { execPath: join(portable, '程序', '风.exe'), connectorDir: join(portable, '别处') },
      ),
    ).toBe(join(portable, '数据'));

    const flat = makeTemp();
    mkdirSync(join(flat, '数据'), { recursive: true });
    expect(
      cfg.findDataFolder({}, { execPath: join(flat, '风.exe'), connectorDir: join(flat, '别处') }),
    ).toBe(join(flat, '数据'));

    const repo = makeTemp();
    mkdirSync(join(repo, '运行数据'), { recursive: true });
    expect(
      cfg.findDataFolder(
        {},
        {
          execPath: join(tmpdir(), 'node.exe'),
          connectorDir: join(repo, 'plugins', 'gemini-bridge', 'connector'),
        },
      ),
    ).toBe(join(repo, '运行数据'));

    expect(
      cfg.findDataFolder(
        {},
        { execPath: join(makeTemp(), 'node.exe'), connectorDir: join(makeTemp(), 'connector') },
      ),
    ).toBeUndefined();
    expect(cfg.findDataFolder({ FENG_DATA_DIR: flat })).toBe(resolve(flat));
  });

  it('没带 FENG_DATA_DIR 时照浏览器记的扩展加载路径找到已装风的数据文件夹，配对写那儿', () => {
    const root = makeTemp();
    const localAppData = join(root, 'Local');
    const dataFolder = join(root, '风', '数据');
    const extensionDir = join(dataFolder, '设置', '插件数据', 'gemini-bridge', '扩展');
    mkdirSync(extensionDir, { recursive: true });
    writeBrowserConfig(localAppData, extensionDir);

    const prepared = idx.resolveConnectorEnv({ LOCALAPPDATA: localAppData });
    expect(prepared.dataFolder).toBe(resolve(dataFolder));
    const config = cfg.parseConfig([], prepared.env);
    expect(config.extensionDir).toBe(cfg.dataFolderExtensionDir(resolve(dataFolder)));
    expect(config.stateDir).toBe(cfg.dataFolderStateDir(resolve(dataFolder)));
    // 配对文件（src/bootstrap.js）落在这个数据文件夹里，和浏览器加载的那份扩展同一处。
    const bootstrap = cfg.writeBootstrap(config.extensionDir, config.port, 'token-读到');
    expect(bootstrap).toBe(join(extensionDir, 'src', 'bootstrap.js'));
    expect(readFileSync(bootstrap, 'utf8')).toContain('token-读到');

    // 带 FENG_DATA_DIR 就照它，不问浏览器；Profile 2 和正斜杠写的路径一样认。
    expect(
      idx.resolveConnectorEnv({ FENG_DATA_DIR: dataFolder, LOCALAPPDATA: localAppData }).dataFolder,
    ).toBe(resolve(dataFolder));
    const other = join(root, '另一处', '数据');
    const slashed = join(other, '设置', '插件数据', 'gemini-bridge', '扩展').replace(/\\/g, '/');
    mkdirSync(join(other, '设置', '插件数据', 'gemini-bridge', '扩展'), { recursive: true });
    writeBrowserConfig(join(root, 'Local2'), slashed, { profile: 'Profile 2' });
    expect(idx.resolveConnectorEnv({ LOCALAPPDATA: join(root, 'Local2') }).dataFolder).toBe(
      resolve(other),
    );
  });

  it('认不出来就退回老地方，并在 stderr 说一句写到哪儿了', () => {
    const root = makeTemp();
    const localAppData = join(root, 'Local');
    // 浏览器里还没有这个扩展：记的是别处的路径，反推不出风的数据文件夹。
    writeBrowserConfig(localAppData, join(root, '别处', '扩展'));
    const prepared = idx.resolveConnectorEnv({ LOCALAPPDATA: localAppData });
    expect(prepared.dataFolder).toBeUndefined();
    expect(prepared.env).toEqual({ LOCALAPPDATA: localAppData });
    // 配置坏了、压根没这个文件、没有 LOCALAPPDATA，都当没找到，交回 config.mjs 的老规矩。
    expect(idx.resolveConnectorEnv({}).dataFolder).toBeUndefined();

    const fallback = cfg.parseConfig(['--save-dir', join(root, 'save')], prepared.env);
    const notice = idx.fallbackNotice(fallback.stateDir);
    expect(notice).toContain(fallback.stateDir);
    expect(notice).toContain('FENG_DATA_DIR');
  });

  it('--max-tabs 和同名环境变量都认，最小 1', () => {
    expect(cfg.parseConfig(['--max-tabs', '5'], {}).maxTabs).toBe(5);
    expect(cfg.parseConfig(['--max-tabs=2'], {}).maxTabs).toBe(2);
    expect(cfg.parseConfig([], { MAX_TABS: '4' }).maxTabs).toBe(4);
    expect(() => cfg.parseConfig(['--max-tabs', '0'], {})).toThrow('并发数不对');
  });

  it('口令只生成一次，引导文件保持旧格式', () => {
    const root = makeTemp();
    const extensionDir = join(root, 'extension');
    const saveDir = join(root, 'save');
    const first = cfg.loadOrCreateToken(saveDir);
    const second = cfg.loadOrCreateToken(saveDir);
    expect(second).toBe(first);
    expect(first).toMatch(/^[0-9a-f]{64}$/);
    expect(existsSync(cfg.tokenPath(saveDir))).toBe(true);

    const file = cfg.writeBootstrap(extensionDir, cfg.DEFAULT_PORT, first);
    expect(readFileSync(file, 'utf8')).toBe(
      "self.FENG_BRIDGE = { url: 'ws://127.0.0.1:18765/gemini-bridge', token: '" + first + "' };",
    );
    cfg.writeBootstrap(extensionDir, cfg.DEFAULT_PORT, cfg.loadOrCreateToken(saveDir));
    expect(readBootstrap(extensionDir).token).toBe(first);
  });

  it('非默认端口起时记日志说清不刷 bootstrap', async () => {
    const root = makeTemp();
    const port = await freePort();
    expect(port).not.toBe(cfg.DEFAULT_PORT);
    const write = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    const logs: string[] = [];
    try {
      const bridge = await bridgeMod.createBridge({
        port,
        extensionDir: join(root, 'extension'),
        saveDir: join(root, 'save'),
        token: '测试口令',
      });
      bridges.push(bridge);
    } finally {
      logs.push(write.mock.calls.map((call) => String(call[0])).join(''));
      write.mockRestore();
    }
    const log = logs.join('');
    expect(log).toContain('不刷新');
    expect(log.toLowerCase()).toContain('bootstrap');
  });

  it('换端口的连接器不写配对文件，免得扩展指到没人听的端口', async () => {
    const root = makeTemp();
    const extensionDir = join(root, 'extension');
    const saveDir = join(root, 'save');
    const port = await freePort();
    expect(port).not.toBe(cfg.DEFAULT_PORT);
    const bridge = await bridgeMod.createBridge({
      port,
      extensionDir,
      saveDir,
      token: cfg.loadOrCreateToken(saveDir),
    });
    bridges.push(bridge);
    expect(existsSync(join(extensionDir, 'src', 'bootstrap.js'))).toBe(false);
  });

  it('同步扩展代码到稳定目录时不碰配对文件', () => {
    const root = makeTemp();
    const source = join(root, '程序', 'extension');
    mkdirSync(join(source, 'src'), { recursive: true });
    writeFileSync(join(source, 'src', 'service-worker.js'), '新代码');
    writeFileSync(join(source, 'src', 'bootstrap.js'), '不该被复制');
    const target = cfg.extensionHomeDir(join(root, 'Documents', 'Gemini'));
    mkdirSync(join(target, 'src'), { recursive: true });
    writeFileSync(join(target, 'src', 'bootstrap.js'), '配对结果');

    // 源目录没有清单就不改版本号、不写版本文件，version 回空串。
    expect(cfg.syncExtension(source, target)).toEqual({
      dir: resolve(target),
      copied: 1,
      version: '',
    });
    expect(readFileSync(join(target, 'src', 'service-worker.js'), 'utf8')).toBe('新代码');
    expect(readFileSync(join(target, 'src', 'bootstrap.js'), 'utf8')).toBe('配对结果');
  });

  it('口令、路径和来源不对都 4001', async () => {
    const ctx = await makeBridge();
    const info = readBootstrap(ctx.extensionDir);
    const good = info.url + '?token=' + info.token;

    const badTokenUrl = new URL(good);
    badTokenUrl.searchParams.set('token', '肯定不对');
    const ws1 = await connect(badTokenUrl.toString());
    expect(await closeCode(ws1)).toBe(cfg.REJECT_CLOSE_CODE);
    ws1.terminate();

    const badPathUrl = new URL(good);
    badPathUrl.pathname = '/别的';
    const ws2 = await connect(badPathUrl.toString());
    expect(await closeCode(ws2)).toBe(cfg.REJECT_CLOSE_CODE);
    ws2.terminate();

    const ws3 = await connect(good, { Origin: 'https://evil.example' });
    expect(await closeCode(ws3)).toBe(cfg.REJECT_CLOSE_CODE);
    ws3.terminate();
  });
});

describe('Gemini 连接器：排队与回答', () => {
  it('status 帧带上连接器版本和认附件，普通 status 仍保持老三件', async () => {
    const ctx = await makeBridge();
    expect(ctx.bridge.status()).toEqual({ connected: false, problem: '', version: '' });
    expect(ctx.bridge.status(true)).toEqual({
      connected: false,
      problem: '',
      version: '',
      connectorVersion: cfg.CONNECTOR_VERSION,
      // 带版本的状态探针同时报这个连接器认附件：代问方据此决定带附件的题能不能转过来。
      features: ['files'],
    });
  });

  it('扩展没连上时 ask 直接回 failed 和原因', async () => {
    const ctx = await makeBridge();
    expect(ctx.bridge.ask('问一句')).toEqual({ status: 'failed', error: cfg.NOT_CONNECTED_ERROR });
  });

  it('并发 1 时一次只交一件，完成后写 Markdown', async () => {
    const ctx = await makeBridge(undefined, 1);
    const info = readBootstrap(ctx.extensionDir);
    const ws = await connect(info.url + '?token=' + info.token);
    await hello(ws);
    expect(ctx.bridge.isConnected()).toBe(true);

    const prompt = '第一题：写一篇关于 Windows 文件名: *? 的报告';
    const first = ctx.bridge.ask(prompt, true);
    const second = ctx.bridge.ask('第二题', false);
    expect(first['id']).toBe('1');
    expect(second['id']).toBe('2');

    const frame1 = await waitFrame(ws, (frame) => frame['type'] === 'ask' && frame['id'] === '1');
    expect(frame1).toMatchObject({ type: 'ask', id: '1', prompt, deepResearch: true });
    await sleep(100);
    const box = inboxes.get(ws);
    if (box === undefined) throw new Error('连接没有待读消息的队列');
    expect(box.frames.some((frame) => frame['type'] === 'ask' && frame['id'] === '2')).toBe(false);

    ws.send(JSON.stringify({ type: 'progress', id: '1', step: '等回答写完' }));
    await waitStep(ctx.bridge, '1', '等回答写完');

    ws.send(
      JSON.stringify({
        type: 'answer',
        id: '1',
        text: '这是回答全文',
        links: ['https://example.com/a', 'https://example.com/b'],
      }),
    );
    const done = await waitStatus(ctx.bridge, '1', 'done');
    expect(done['answer']).toBe('这是回答全文');
    expect(done['links']).toEqual(['https://example.com/a', 'https://example.com/b']);

    const frame2 = await waitFrame(ws, (frame) => frame['type'] === 'ask' && frame['id'] === '2');
    expect(frame2).toMatchObject({ id: '2', prompt: '第二题', deepResearch: false });

    const now = new Date();
    const dateDir = join(
      ctx.saveDir,
      now.getFullYear() + '-' + pad(now.getMonth() + 1) + '-' + pad(now.getDate()),
    );
    const files = readdirSync(dateDir).filter((name) => name.endsWith('.md'));
    expect(files.length).toBeGreaterThan(0);
    const name = files[0];
    if (name === undefined) throw new Error('没写出 Markdown');
    expect(name).toMatch(/^\d{2}-\d{2} .+\.md$/);
    expect(name).not.toMatch(/[<>:"/\\|?*]/);
    const md = readFileSync(join(dateDir, name), 'utf8');
    expect(md).toContain(prompt);
    expect(md).toContain('这是回答全文');
    expect(md).toContain('https://example.com/a');
  });

  it('search 站交给扩展时带 site，文件名前加站名', async () => {
    const ctx = await makeBridge(undefined, 1);
    const info = readBootstrap(ctx.extensionDir);
    const ws = await connect(info.url + '?token=' + info.token);
    await hello(ws);

    const asked = ctx.bridge.ask('今天有什么新闻', false, 'search');
    expect(asked['id']).toBe('1');
    const frame = await waitFrame(ws, (f) => f['type'] === 'ask' && f['id'] === '1');
    expect(frame).toMatchObject({ site: 'search', deepResearch: false });

    ws.send(
      JSON.stringify({
        type: 'answer',
        id: '1',
        text: '今天的新闻正文',
        links: ['https://example.com/news'],
      }),
    );
    const done = await waitStatus(ctx.bridge, '1', 'done');
    expect(done['answer']).toBe('今天的新闻正文');

    const now = new Date();
    const dateDir = join(
      ctx.saveDir,
      now.getFullYear() + '-' + pad(now.getMonth() + 1) + '-' + pad(now.getDate()),
    );
    const files = readdirSync(dateDir).filter((name) => name.endsWith('.md'));
    const name = files.find((item) => item.includes('谷歌搜索'));
    if (name === undefined) throw new Error('没写出谷歌搜索的 Markdown');
    expect(name).toMatch(/^\d{2}-\d{2} 谷歌搜索 .+\.md$/);
    const md = readFileSync(join(dateDir, name), 'utf8');
    expect(md).toContain('谷歌搜索 AI 模式');
    ws.terminate();
  });

  it('search 和 gemini 共用同一个标签页上限', async () => {
    const ctx = await makeBridge(undefined, 1);
    const info = readBootstrap(ctx.extensionDir);
    const ws = await connect(info.url + '?token=' + info.token);
    await hello(ws);

    ctx.bridge.ask('甲', false, 'search');
    ctx.bridge.ask('乙', false, 'gemini');
    const first = await waitFrame(ws, (f) => f['type'] === 'ask' && f['id'] === '1');
    expect(first).toMatchObject({ prompt: '甲', site: 'search' });
    await sleep(100);
    const box = inboxes.get(ws);
    if (box === undefined) throw new Error('连接没有待读消息的队列');
    expect(box.frames.some((f) => f['type'] === 'ask' && f['id'] === '2')).toBe(false);
    expect(ctx.bridge.result('2')['status']).toBe('queued');

    ws.send(JSON.stringify({ type: 'answer', id: '1', text: '甲答', links: [] }));
    const second = await waitFrame(ws, (f) => f['type'] === 'ask' && f['id'] === '2');
    expect(second).toMatchObject({ prompt: '乙', site: 'gemini' });
    ws.send(JSON.stringify({ type: 'answer', id: '2', text: '乙答', links: [] }));
    await waitStatus(ctx.bridge, '2', 'done');
    ws.terminate();
  });

  it('site 不认识就报清楚', async () => {
    const ctx = await makeBridge();
    expect(ctx.bridge.ask('题', false, 'bing')).toEqual({
      status: 'failed',
      error: 'site 只能是 gemini 或 search',
    });
  });

  it('扩展报错落到 failed', async () => {
    const ctx = await makeBridge();
    const info = readBootstrap(ctx.extensionDir);
    const ws = await connect(info.url + '?token=' + info.token);
    await hello(ws);
    ctx.bridge.ask('会失败的题');
    await waitStatus(ctx.bridge, '1', 'running');
    ws.send(JSON.stringify({ type: 'error', id: '1', reason: 'not-logged-in' }));
    const failed = await waitStatus(ctx.bridge, '1', 'failed');
    expect(failed['error']).toBe('not-logged-in');
  });

  it('默认同时发 maxTabs 件，超出的排队，完成一件补一件', async () => {
    const ctx = await makeBridge(undefined, 2);
    const info = readBootstrap(ctx.extensionDir);
    const ws = await connect(info.url + '?token=' + info.token);
    await hello(ws);
    expect(ctx.bridge.maxTabs()).toBe(2);

    const a = ctx.bridge.ask('甲');
    const b = ctx.bridge.ask('乙');
    const c = ctx.bridge.ask('丙');
    expect(a['id']).toBe('1');
    expect(b['id']).toBe('2');
    expect(c['id']).toBe('3');
    const frameA = await waitFrame(ws, (f) => f['type'] === 'ask' && f['id'] === '1');
    const frameB = await waitFrame(ws, (f) => f['type'] === 'ask' && f['id'] === '2');
    expect(frameA['prompt']).toBe('甲');
    expect(frameB['prompt']).toBe('乙');
    await sleep(100);
    const box = inboxes.get(ws);
    if (box === undefined) throw new Error('连接没有待读消息的队列');
    // 第三件排队，不能先发出去。
    expect(box.frames.some((f) => f['type'] === 'ask' && f['id'] === '3')).toBe(false);
    expect(ctx.bridge.result('3')['status']).toBe('queued');

    ws.send(JSON.stringify({ type: 'answer', id: '1', text: '甲答', links: [] }));
    const frameC = await waitFrame(ws, (f) => f['type'] === 'ask' && f['id'] === '3');
    expect(frameC['prompt']).toBe('丙');
    expect(ctx.bridge.result('3')['status']).toBe('running');
    ws.send(JSON.stringify({ type: 'answer', id: '2', text: '乙答', links: [] }));
    ws.send(JSON.stringify({ type: 'answer', id: '3', text: '丙答', links: [] }));
    await waitStatus(ctx.bridge, '3', 'done');
    ws.terminate();
  });

  it('细分原因原样写进结果，限流时退回一次只跑一件并写明', async () => {
    const ctx = await makeBridge(undefined, 3);
    const info = readBootstrap(ctx.extensionDir);
    const ws = await connect(info.url + '?token=' + info.token);
    await hello(ws);

    // 细分原因不能吞掉。
    ctx.bridge.ask('开标签页失败');
    await waitStatus(ctx.bridge, '1', 'running');
    ws.send(JSON.stringify({ type: 'error', id: '1', reason: 'no-page:create-failed' }));
    expect((await waitStatus(ctx.bridge, '1', 'failed'))['error']).toBe('no-page:create-failed');

    ctx.bridge.ask('脚本没就绪');
    await waitStatus(ctx.bridge, '2', 'running');
    ws.send(JSON.stringify({ type: 'error', id: '2', reason: 'no-page:content-not-ready' }));
    expect((await waitStatus(ctx.bridge, '2', 'failed'))['error']).toBe(
      'no-page:content-not-ready',
    );

    expect(ctx.bridge.maxTabs()).toBe(3);
    ctx.bridge.ask('触发限流');
    await waitStatus(ctx.bridge, '3', 'running');
    ws.send(JSON.stringify({ type: 'error', id: '3', reason: 'rate-limited' }));
    const limited = await waitStatus(ctx.bridge, '3', 'failed');
    expect(limited['error']).toBe('Gemini 提示限流，已改成一次只跑一件');
    expect(ctx.bridge.maxTabs()).toBe(1);
    ws.terminate();
  });
});

describe('Gemini 连接器：深度研究两段交互', () => {
  it('扩展回拟定方案就停在 awaiting_plan，wait 当场返回方案且不落盘', async () => {
    const ctx = await makeBridge(undefined, 1);
    const info = readBootstrap(ctx.extensionDir);
    const ws = await connect(info.url + '?token=' + info.token);
    await hello(ws);

    const asked = ctx.bridge.ask('写一份报告', true);
    const id = String(asked['id']);
    await waitFrame(ws, (f) => f['type'] === 'ask' && f['id'] === id);

    const waiting = ctx.bridge.wait(id, 60 * 1000);
    ws.send(JSON.stringify({ type: 'plan', id, plan: '拟定方案：先查 A，再写 B' }));

    const got = await waiting;
    expect(got['status']).toBe('awaiting_plan');
    expect(got['plan']).toBe('拟定方案：先查 A，再写 B');

    const now = ctx.bridge.result(id);
    expect(now['status']).toBe('awaiting_plan');
    expect(now['plan']).toBe('拟定方案：先查 A，再写 B');
    expect(now['answer']).toBeUndefined();
    expect(now['error']).toBeUndefined();

    // 等审核期间标签页留着，这件还在跑：不再放第二件进来（并发 1）。
    const second = ctx.bridge.ask('第二题', false);
    await sleep(100);
    const box = inboxes.get(ws);
    if (box === undefined) throw new Error('连接没有待读消息的队列');
    expect(box.frames.some((f) => f['type'] === 'ask' && f['id'] === second['id'])).toBe(false);
    ws.terminate();
  });

  it('修改方案把意见交给扩展，新方案再回传仍是 awaiting_plan', async () => {
    const ctx = await makeBridge(undefined, 1);
    const info = readBootstrap(ctx.extensionDir);
    const ws = await connect(info.url + '?token=' + info.token);
    await hello(ws);

    const asked = ctx.bridge.ask('写一份报告', true);
    const id = String(asked['id']);
    await waitFrame(ws, (f) => f['type'] === 'ask' && f['id'] === id);
    ws.send(JSON.stringify({ type: 'plan', id, plan: '第一版方案' }));
    await waitStatus(ctx.bridge, id, 'awaiting_plan');

    // 不在等审核的编号不能乱点开始研究。
    expect(ctx.bridge.planAction(id, 'go', '')).toEqual({
      status: 'failed',
      error: 'action 只能是 start 或 revise',
    });

    const acted = ctx.bridge.planAction(id, 'revise', '多查几篇，加对比');
    expect(acted['status']).toBe('running');
    const frame = await waitFrame(ws, (f) => f['type'] === 'plan-action' && f['id'] === id);
    expect(frame).toEqual({
      type: 'plan-action',
      id,
      action: 'revise',
      feedback: '多查几篇，加对比',
    });

    ws.send(JSON.stringify({ type: 'plan', id, plan: '第二版方案：查十篇并做对比' }));
    const next = await waitStatus(ctx.bridge, id, 'awaiting_plan');
    expect(next['plan']).toBe('第二版方案：查十篇并做对比');
    ws.terminate();
  });

  it('点开始研究后等最终报告，写完落盘到我的/Gemini', async () => {
    const ctx = await makeBridge(undefined, 1);
    const info = readBootstrap(ctx.extensionDir);
    const ws = await connect(info.url + '?token=' + info.token);
    await hello(ws);

    const asked = ctx.bridge.ask('写一份报告', true);
    const id = String(asked['id']);
    await waitFrame(ws, (f) => f['type'] === 'ask' && f['id'] === id);
    ws.send(JSON.stringify({ type: 'plan', id, plan: '拟定方案' }));
    await waitStatus(ctx.bridge, id, 'awaiting_plan');

    const acted = ctx.bridge.planAction(id, 'start');
    expect(acted['status']).toBe('running');
    const frame = await waitFrame(ws, (f) => f['type'] === 'plan-action' && f['id'] === id);
    expect(frame).toMatchObject({ action: 'start', feedback: '' });

    ws.send(
      JSON.stringify({
        type: 'answer',
        id,
        text: '最终研究报告正文',
        links: ['https://example.com/report'],
      }),
    );
    const done = await waitStatus(ctx.bridge, id, 'done');
    expect(done['answer']).toBe('最终研究报告正文');
    const file = done['file'];
    expect(typeof file).toBe('string');
    expect(existsSync(String(file))).toBe(true);
    expect(readFileSync(String(file), 'utf8')).toContain('最终研究报告正文');
    // 已经开跑了就不再等审核。
    expect(ctx.bridge.planAction(id, 'start')).toEqual({
      status: 'failed',
      error: '这件不在等方案审核',
    });
    ws.terminate();
  });
});

describe('Gemini 连接器：MCP 入口', () => {
  it('端口被占时以代问客户端身份照常起 MCP 服务', async () => {
    const port = await freePort();
    const root = makeTemp();
    const extensionDir = join(root, 'ext');
    const saveDir = join(root, 'save');
    // 口令由 index.mjs 从这份临时目录里读，假服务按同一份文件核对，不碰本机真口令。
    cfg.loadOrCreateToken(saveDir);
    const tokenFile = cfg.tokenPath(saveDir);

    // 先占住端口：冒充已经跑着的那个连接器，只开 /gemini-client 代问通道。
    const paths: string[] = [];
    const relay = new WebSocketServer({ host: '127.0.0.1', port });
    relay.on('connection', (ws, req) => {
      const url = new URL(req.url ?? '', 'http://127.0.0.1');
      paths.push(url.pathname);
      if (url.searchParams.get('token') !== readFileSync(tokenFile, 'utf8').trim()) {
        ws.close(cfg.REJECT_CLOSE_CODE);
        return;
      }
      ws.on('error', () => undefined);
      ws.on('message', (data) => {
        const frame = JSON.parse((data as Buffer).toString('utf8')) as {
          id?: unknown;
          args?: { prompt?: unknown };
        };
        ws.send(
          JSON.stringify({
            id: frame.id,
            ok: true,
            data: {
              status: 'done',
              answer: '代问服务答的：' + String(frame.args?.prompt),
              links: [],
            },
          }),
        );
      });
    });
    await new Promise<void>((ok) => {
      if (relay.address() !== null) ok();
      else relay.once('listening', () => ok());
    });

    const transport = new StdioClientTransport({
      command: process.execPath,
      args: [
        INDEX_FILE,
        '--port',
        String(port),
        '--extension-dir',
        extensionDir,
        '--save-dir',
        saveDir,
      ],
    });
    const client = new Client({ name: 'test', version: '1.0.0' });
    try {
      await client.connect(transport);
      const asked = await client.callTool({
        name: 'gemini_ask',
        arguments: { prompt: '端口被占也要能问' },
      });
      expect(JSON.parse(firstText(asked))).toEqual({
        status: 'done',
        answer: '代问服务答的：端口被占也要能问',
        links: [],
      });
      // 走的确实是代问通道，端口归假服务占着：先探一次认出是连接器（status），再代问，两次都走 /gemini-client。
      expect(paths.length).toBeGreaterThan(0);
      expect(paths.every((path) => path === '/gemini-client')).toBe(true);
    } finally {
      await client.close();
      for (const ws of relay.clients) ws.terminate();
      await new Promise<void>((ok) => relay.close(() => ok()));
    }
  });

  it('用 SDK 的 stdio 服务给出四个工具和结果', async () => {
    const port = await freePort();
    const root = makeTemp();
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: [
        INDEX_FILE,
        '--port',
        String(port),
        '--extension-dir',
        join(root, 'ext'),
        '--save-dir',
        join(root, 'save'),
      ],
    });
    const client = new Client({ name: 'test', version: '1.0.0' });
    await client.connect(transport);
    try {
      const listed = await client.listTools();
      expect(listed.tools.map((tool) => tool.name)).toEqual([
        'gemini_ask',
        'gemini_result',
        'gemini_wait',
        'gemini_plan_action',
      ]);
      const asked = await client.callTool({
        name: 'gemini_ask',
        arguments: { prompt: '测试一下' },
      });
      expect(JSON.parse(firstText(asked))).toEqual({
        status: 'failed',
        error: cfg.NOT_CONNECTED_ERROR,
      });
      const got = await client.callTool({ name: 'gemini_result', arguments: { id: '没有' } });
      expect(JSON.parse(firstText(got))).toEqual({ status: 'failed', error: '没有这个编号' });
    } finally {
      await client.close();
    }
  });

  it('经 MCP 的 gemini_plan_action 把 revise 和 start 交给占端口的连接器', async () => {
    const port = await freePort();
    const root = makeTemp();
    const extensionDir = join(root, 'ext');
    const saveDir = join(root, 'save');
    cfg.loadOrCreateToken(saveDir);
    const tokenFile = cfg.tokenPath(saveDir);

    // 假服务占住端口：记下每次代问的 op 和参数，按 action 回执，顺便演示失败怎么回。
    const calls: { op?: unknown; args?: Record<string, unknown> }[] = [];
    const relay = new WebSocketServer({ host: '127.0.0.1', port });
    relay.on('connection', (ws, req) => {
      const url = new URL(req.url ?? '', 'http://127.0.0.1');
      if (url.searchParams.get('token') !== readFileSync(tokenFile, 'utf8').trim()) {
        ws.close(cfg.REJECT_CLOSE_CODE);
        return;
      }
      ws.on('error', () => undefined);
      ws.on('message', (data) => {
        const frame = JSON.parse((data as Buffer).toString('utf8')) as {
          id?: unknown;
          op?: unknown;
          args?: Record<string, unknown>;
        };
        const args = frame.args ?? {};
        calls.push({ op: frame.op, args });
        if (args['id'] === '9') {
          ws.send(JSON.stringify({ id: frame.id, ok: false, error: '这件不在等方案审核' }));
          return;
        }
        const step = args['action'] === 'start' ? '点开始研究' : '按意见改方案';
        ws.send(JSON.stringify({ id: frame.id, ok: true, data: { status: 'running', step } }));
      });
    });
    await new Promise<void>((ok) => {
      if (relay.address() !== null) ok();
      else relay.once('listening', () => ok());
    });

    const transport = new StdioClientTransport({
      command: process.execPath,
      args: [
        INDEX_FILE,
        '--port',
        String(port),
        '--extension-dir',
        extensionDir,
        '--save-dir',
        saveDir,
      ],
    });
    const client = new Client({ name: 'test', version: '1.0.0' });
    try {
      await client.connect(transport);
      const revised = await client.callTool({
        name: 'gemini_plan_action',
        arguments: { id: '1', action: 'revise', feedback: '多查几篇，加对比' },
      });
      expect(JSON.parse(firstText(revised))).toEqual({ status: 'running', step: '按意见改方案' });
      const started = await client.callTool({
        name: 'gemini_plan_action',
        arguments: { id: '2', action: 'start' },
      });
      expect(JSON.parse(firstText(started))).toEqual({ status: 'running', step: '点开始研究' });
      // 对端说这件不在等审核，原样当 failed 交回。
      const refused = await client.callTool({
        name: 'gemini_plan_action',
        arguments: { id: '9', action: 'start' },
      });
      expect(JSON.parse(firstText(refused))).toEqual({
        status: 'failed',
        error: '这件不在等方案审核',
      });
      // 占端口的先被探一次（op: 'status'），认出是连接器才代问。
      expect(calls[0]).toEqual({ op: 'status', args: {} });
      // 两次审核都是发 op: 'plan' 请对端代办，start 不带意见时补空串。
      expect(calls.filter((call) => call.op === 'plan')).toEqual([
        { op: 'plan', args: { id: '1', action: 'revise', feedback: '多查几篇，加对比' } },
        { op: 'plan', args: { id: '2', action: 'start', feedback: '' } },
        { op: 'plan', args: { id: '9', action: 'start', feedback: '' } },
      ]);
      // 参数不对在本地就挡下来，不发给对端。
      const bad = await client.callTool({
        name: 'gemini_plan_action',
        arguments: { id: '3', action: 'go' },
      });
      expect(bad.isError).toBe(true);
      expect(firstText(bad)).toBe('action 只能是 start 或 revise');
      expect(calls.filter((call) => call.op === 'plan')).toHaveLength(3);
    } finally {
      await client.close();
      for (const ws of relay.clients) ws.terminate();
      await new Promise<void>((ok) => relay.close(() => ok()));
    }
  });
});
