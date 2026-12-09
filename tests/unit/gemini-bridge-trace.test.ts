import { Buffer } from 'node:buffer';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { WebSocket } from 'ws';
import { afterEach, describe, expect, it } from 'vitest';

// 题目流水：扩展和连接器之间那几条 trace 帧落进 风数据目录/缓存/日志/gemini-<日期>.log 的样子。
// 这里按真实顺序假扮扩展回节点，验一题走完日志里节点齐全、顺序对，且不落提问和回答正文。

const BRIDGE_URL = new URL('../../plugins/gemini-bridge/connector/bridge.mjs', import.meta.url)
  .href;

interface BridgeOptions {
  readonly port: number;
  readonly extensionDir: string;
  readonly saveDir: string;
  readonly token: string;
  readonly writePairing?: boolean;
  readonly logDir?: string | false;
  /** 题号前缀：默认每次启动随机，单测给空串让题号就是 1、2。 */
  readonly session?: string;
}

interface BridgeHandle {
  readonly ask: (prompt: string, deepResearch?: boolean, site?: string) => { id: string };
  readonly wait: (id: string, maxWaitMs?: number) => Promise<{ status: string; answer?: string }>;
  readonly close: () => Promise<void>;
}

interface BridgeModule {
  readonly createBridge: (options: BridgeOptions) => Promise<BridgeHandle>;
}

const openBridges: BridgeHandle[] = [];
const openSockets: WebSocket[] = [];
const tempDirs: string[] = [];
const boxes = new WeakMap<
  WebSocket,
  {
    frames: Record<string, unknown>[];
    waiters: ((frame: Record<string, unknown>) => void)[];
  }
>();
const savedDataDir = process.env['FENG_DATA_DIR'];

afterEach(async () => {
  for (const ws of openSockets.splice(0)) {
    try {
      ws.terminate();
    } catch {
      /* 已经断了 */
    }
  }
  for (const bridge of openBridges.splice(0)) await bridge.close();
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
  }
  if (savedDataDir === undefined) delete process.env['FENG_DATA_DIR'];
  else process.env['FENG_DATA_DIR'] = savedDataDir;
});

async function freePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((ok) => server.listen(0, '127.0.0.1', () => ok()));
  const address = server.address();
  if (address === null || typeof address === 'string') throw new Error('没拿到空闲端口');
  const port = address.port;
  await new Promise<void>((ok) => server.close(() => ok()));
  return port;
}

function connect(url: string): Promise<WebSocket> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url);
    boxes.set(ws, { frames: [], waiters: [] });
    ws.on('message', (data: unknown) => {
      const box = boxes.get(ws);
      if (box === undefined) return;
      const text = Buffer.isBuffer(data)
        ? data.toString('utf8')
        : Array.isArray(data)
          ? Buffer.concat(data as Buffer[]).toString('utf8')
          : Buffer.from(data as ArrayBuffer).toString('utf8');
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
    ws.on('error', () => undefined);
    ws.once('error', reject);
    ws.once('open', () => {
      openSockets.push(ws);
      resolve(ws);
    });
  });
}

async function nextFrame(ws: WebSocket, timeoutMs = 5000): Promise<Record<string, unknown>> {
  const box = boxes.get(ws);
  if (box === undefined) throw new Error('连接没有待读消息的队列');
  const deadline = Date.now() + timeoutMs;
  while (Date.now() <= deadline) {
    const frame = box.frames.shift();
    if (frame !== undefined) return frame;
    await new Promise((ok) => setTimeout(ok, 10));
  }
  throw new Error('等不到帧');
}

function pad(value: number): string {
  return String(value).padStart(2, '0');
}

function todayDir(now = new Date()): string {
  return now.getFullYear() + '-' + pad(now.getMonth() + 1) + '-' + pad(now.getDate());
}

/** 日志行：<日期> <时间> #<编号> <节点> [细节]。按行取节点，顺序就是发生的顺序。 */
function phases(text: string): string[] {
  return text
    .split('\n')
    .filter((line) => line !== '')
    .map((line) => line.split(' ')[3] ?? '');
}

async function until(ok: () => boolean, timeoutMs = 5000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() <= deadline) {
    if (ok()) return;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error('等到超时');
}

/** 起一个连接器，流水分天落在临时数据目录的 缓存/日志 下。 */
async function makeBridge(): Promise<{
  bridge: BridgeHandle;
  port: number;
  token: string;
  root: string;
  logDir: string;
}> {
  const root = mkdtempSync(join(tmpdir(), 'gemini-trace-'));
  tempDirs.push(root);
  process.env['FENG_DATA_DIR'] = root;
  const port = await freePort();
  const token = 'a'.repeat(64);
  const { createBridge } = (await import(BRIDGE_URL)) as BridgeModule;
  const bridge = await createBridge({
    port,
    // 临时端口上跑，显式打开写配对：生产默认只给占住 18765 的那个连接器写。
    writePairing: true,
    // 题号不带随机前缀，断言里直接写 1、2。
    session: '',
    extensionDir: join(root, 'extension'),
    saveDir: join(root, '我的', 'Gemini'),
    token,
  });
  openBridges.push(bridge);
  return { bridge, port, token, root, logDir: join(root, '缓存', '日志') };
}

async function hello(port: number, token: string): Promise<WebSocket> {
  const ws = await connect('ws://127.0.0.1:' + port + '/gemini-bridge?token=' + token);
  ws.send(JSON.stringify({ type: 'hello', version: 'test' }));
  expect((await nextFrame(ws))['type']).toBe('hello-ok');
  return ws;
}

describe('Gemini 每题流水', () => {
  it('一题走完：日志里节点齐全、顺序对，只落一份按天文件', async () => {
    const { bridge, port, token, logDir } = await makeBridge();
    const ws = await hello(port, token);

    const asked = bridge.ask('这道题的问题正文不能进日志', false, 'gemini');
    const id = String(asked.id);
    expect((await nextFrame(ws))['type']).toBe('ask');

    // 按扩展真实发的顺序回节点：开写 → 见停止按钮 → 停止按钮消失 → 见完成标记 → 判完成。
    for (const [phase, detail] of [
      ['开写', '正文长度=0'],
      ['见停止按钮', ''],
      ['停止按钮消失', '正文长度=42'],
      ['见完成标记', '正文长度=42'],
      ['判完成', '依据=完成标记 正文长度=42'],
    ] as const) {
      ws.send(JSON.stringify({ type: 'trace', id, phase, detail }));
    }
    ws.send(JSON.stringify({ type: 'answer', id, text: '这段回答正文也不能进日志', links: [] }));
    expect((await bridge.wait(id, 5000)).status).toBe('done');
    // service worker 答完就关页，那一条跟在回答后面。
    ws.send(JSON.stringify({ type: 'trace', id, phase: '关页', detail: '' }));

    const file = join(logDir, 'gemini-' + todayDir() + '.log');
    await until(() => {
      try {
        return readFileSync(file, 'utf8').includes('关页');
      } catch {
        return false;
      }
    });

    expect(readdirSync(logDir)).toEqual(['gemini-' + todayDir() + '.log']);
    const text = readFileSync(file, 'utf8');
    expect(phases(text)).toEqual([
      '开页',
      '开写',
      '见停止按钮',
      '停止按钮消失',
      '见完成标记',
      '判完成',
      '交回回答',
      '关页',
    ]);
    // 一题一个编号：这一题所有行都带同一个 #id。
    for (const line of text.split('\n').filter((item) => item !== '')) {
      expect(line).toContain(' #' + id + ' ');
    }
    // 判完成写清依据哪个信号和正文长度；提问和回答正文一个字都不进日志。
    expect(text).toContain('判完成 依据=完成标记 正文长度=42');
    expect(text).toContain('开页 site=gemini 深度研究=否');
    expect(text).not.toContain('不能进日志');
    expect(text).not.toContain('这段回答正文');
  });

  it('没跑完的一题也留一条：报错原因和关页都在日志里', async () => {
    const { bridge, port, token, logDir } = await makeBridge();
    const ws = await hello(port, token);

    const asked = bridge.ask('第二题', false, 'search');
    const id = String(asked.id);
    expect((await nextFrame(ws))['type']).toBe('ask');
    ws.send(JSON.stringify({ type: 'trace', id, phase: '开写', detail: '正文长度=0' }));
    ws.send(JSON.stringify({ type: 'trace', id, phase: '报错', detail: '原因=timeout' }));
    ws.send(JSON.stringify({ type: 'error', id, reason: 'timeout' }));
    expect((await bridge.wait(id, 5000)).status).toBe('failed');
    ws.send(JSON.stringify({ type: 'trace', id, phase: '关页', detail: '' }));

    const file = join(logDir, 'gemini-' + todayDir() + '.log');
    await until(() => {
      try {
        return readFileSync(file, 'utf8').includes('关页');
      } catch {
        return false;
      }
    });
    const text = readFileSync(file, 'utf8');
    expect(phases(text)).toEqual(['开页', '开写', '报错', '失败', '关页']);
    expect(text).toContain('失败 原因=timeout');
    expect(text).toContain('开页 site=search');
    expect(text).not.toContain('第二题');
  });
});
