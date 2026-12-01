import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSocket } from 'ws';
import { afterAll, afterEach, describe, expect, it } from 'vitest';
import { createPluginCapabilities } from '../../apps/base/src/kernel/capabilities';

const PLUGIN_DIR = fileURLToPath(new URL('../../plugins/gemini-bridge/', import.meta.url));
const BOOTSTRAP_FILE = join(PLUGIN_DIR, 'extension', 'src', 'bootstrap.js');
/** 插件私有数据目录只用来定 scope 边界，放系统临时目录，跑完删掉。 */
const DATA_DIR = mkdtempSync(join(tmpdir(), 'gemini-bridge-unit-'));
const tempDirs: string[] = [];

/** 服务端只拿 ctx.fs(scope)：夹具按基座同一口径造能力，pluginDir 指真实插件目录。 */
function makeCtx(pluginDir = PLUGIN_DIR): unknown {
  return { fs: createPluginCapabilities('gemini-bridge', { pluginDir, dataDir: DATA_DIR }).fs };
}

interface BridgeInfo {
  readonly url: string;
  readonly token: string;
}

interface BridgeService {
  readonly status: () => {
    readonly state: string;
    readonly version: string;
    /** 引导文件写不出去时才出现，写成功时没有这个字段。 */
    readonly bootstrapError?: string;
  };
  readonly ask: (input: { prompt?: string; deepResearch?: boolean }) => {
    readonly ok: boolean;
    readonly reason: string;
  };
}

interface Applied {
  readonly dispose: () => void;
  readonly service: BridgeService;
}

/** 插件入口是 .mjs，类型手写一份：动态导入拿到的是 any，断言后不再到处漏成 any。 */
interface BridgeModule {
  readonly default: (ctx: unknown, resources: unknown) => () => void;
}

let dispose: (() => void) | undefined;

/** 引导文件是监听回调里异步写的，等它出现且内容完整到能解析。 */
async function waitForBootstrap(timeoutMs = 5000): Promise<BridgeInfo> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() <= deadline) {
    if (existsSync(BOOTSTRAP_FILE)) {
      try {
        return readBridge();
      } catch {
        // 文件刚建出来还没写完，再等一轮。
      }
    }
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error('等引导文件超时');
}

/** 从引导文件里读出地址和口令，它是自.FENG_BRIDGE 赋值，不是 JSON。 */
function readBridge(): BridgeInfo {
  const text = readFileSync(BOOTSTRAP_FILE, 'utf8');
  const urlMatch = /url:\s*'([^']+)'/.exec(text);
  const tokenMatch = /token:\s*'([^']+)'/.exec(text);
  if (urlMatch === null || tokenMatch === null) {
    throw new Error('引导文件格式不对：读不出地址或口令');
  }
  return { url: urlMatch[1], token: tokenMatch[1] };
}

async function applyPlugin(pluginDir = PLUGIN_DIR): Promise<Applied> {
  const mod = (await import('../../plugins/gemini-bridge/server/index.mjs')) as BridgeModule;
  const provided = new Map<string, unknown>();
  const resources = {
    provide(name: string, value: unknown) {
      provided.set(name, value);
      return { dispose: () => undefined };
    },
  };
  const stop = mod.default(makeCtx(pluginDir), resources);
  dispose = stop;
  const service = provided.get('service');
  if (typeof service !== 'object' || service === null) {
    throw new Error('插件没登记 service');
  }
  return { dispose: stop, service: service as BridgeService };
}

/** 引导文件里地址和口令是分开的，连接时把口令拼进查询串。 */
function connectUrl(bridge: BridgeInfo): string {
  return bridge.url + '?token=' + bridge.token;
}

function connect(url: string): Promise<WebSocket> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url);
    ws.once('open', () => resolve(ws));
    ws.once('error', reject);
  });
}

function nextMessage(ws: WebSocket): Promise<Record<string, unknown>> {
  return new Promise((resolve) => {
    ws.once('message', (data) => {
      const text = Buffer.isBuffer(data)
        ? data.toString('utf8')
        : Array.isArray(data)
          ? Buffer.concat(data).toString('utf8')
          : Buffer.from(data).toString('utf8');
      resolve(JSON.parse(text) as Record<string, unknown>);
    });
  });
}

afterEach(() => {
  dispose?.();
  dispose = undefined;
  // 只删测试生成的引导文件；src 里还有扩展的源码，整个目录删掉会把扩展一起删没。
  rmSync(BOOTSTRAP_FILE, { force: true });
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
  }
});

afterAll(() => {
  // 私有数据目录只做 scope 比对，没有落盘内容，删掉不留痕。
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
    const { service } = await applyPlugin();
    const bridge = await waitForBootstrap();
    expect(service.status()).toEqual({ state: '未连接', version: '' });

    const ws = await connect(connectUrl(bridge));
    ws.send(JSON.stringify({ type: 'hello', extensionId: 'ext-test', version: '1.2.3' }));
    expect(await nextMessage(ws)).toEqual({ type: 'hello-ok' });
    expect(service.status()).toEqual({ state: '已连接', version: '1.2.3' });

    ws.send(JSON.stringify({ type: 'ping' }));
    expect(await nextMessage(ws)).toEqual({ type: 'pong' });
    ws.terminate();
  });

  it('ask 这轮返回还没做的错误，不做交题', async () => {
    const { service } = await applyPlugin();
    const result = service.ask({ prompt: '你好', deepResearch: false });
    expect(result.ok).toBe(false);
    expect(result.reason).toContain('还没做');
  });

  it('引导文件写不出去时状态里报出来，不静默吞掉', async () => {
    // pluginDir 指到临时目录：引导文件落在 scope 外，ctx.fs 越界拒写。
    const foreignRoot = mkdtempSync(join(tmpdir(), 'gemini-bridge-foreign-'));
    tempDirs.push(foreignRoot);
    const { service } = await applyPlugin(join(foreignRoot, 'plugin'));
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
