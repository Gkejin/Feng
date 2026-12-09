import { Buffer } from 'node:buffer';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer as createHttpServer } from 'node:http';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { URL } from 'node:url';
import { WebSocket, WebSocketServer } from 'ws';
import { afterEach, describe, expect, it } from 'vitest';
import { createGateway } from './client.mjs';
import {
  NOT_CONNECTED_ERROR,
  PORT_FALLBACK_SPAN,
  loadOrCreateToken,
  loadRecordedPort,
} from './config.mjs';

const openGateways = [];
const openServers = [];
const tempDirs = [];
const boxes = new WeakMap();

afterEach(async () => {
  for (const gateway of openGateways.splice(0)) await gateway.close();
  for (const stop of openServers.splice(0)) await stop();
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
  }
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

function makeDirs() {
  const root = mkdtempSync(join(tmpdir(), 'gemini-gateway-'));
  tempDirs.push(root);
  return {
    saveDir: join(root, 'save'),
    extensionDir: join(root, 'extension'),
  };
}

async function makeGateway(port, token, extra = {}) {
  const dirs = makeDirs();
  // 题号不带随机前缀，断言里直接写 1、2。
  const gateway = createGateway({ port, token, ...dirs, session: '', ...extra });
  openGateways.push(gateway);
  return { gateway, dirs };
}

/** 占住端口的普通 HTTP 服务：不接 WebSocket，不是连接器。 */
async function occupyWithPlainServer(port) {
  const plain = createHttpServer((request, response) => {
    response.statusCode = 500;
    response.end();
  });
  await new Promise((ok) => plain.listen(port, '127.0.0.1', ok));
  openServers.push(() => new Promise((ok) => plain.close(() => ok())));
}

/** 假的对端：占着端口、按 bridge.mjs 的 /gemini-client 协议回话。 */
async function startFakeRelay(port, token) {
  const wss = new WebSocketServer({ noServer: true });
  const http = createHttpServer();
  const seen = [];
  const answers = new Map();
  let nextId = 7;
  http.on('upgrade', (req, socket, head) => {
    const url = new URL(req.url ?? '', 'http://127.0.0.1');
    if (url.pathname !== '/gemini-client' || url.searchParams.get('token') !== token) {
      socket.destroy();
      return;
    }
    wss.handleUpgrade(req, socket, head, (ws) => wss.emit('connection', ws, req));
  });
  wss.on('connection', (ws) => {
    ws.on('message', (data) => {
      let frame;
      try {
        frame = JSON.parse(String(data));
      } catch {
        return;
      }
      seen.push(frame);
      const reply = (payload) => ws.send(JSON.stringify(payload));
      if (frame.op === 'ask') {
        const id = String(nextId++);
        answers.set(id, '代问的回答');
        reply({ id: frame.id, ok: true, data: { id } });
        return;
      }
      if (frame.op === 'status') {
        reply({ id: frame.id, ok: true, data: { connected: true, problem: '', version: '1.0.0' } });
        return;
      }
      if (frame.op === 'result') {
        const asked = String(frame.args?.id ?? frame.args);
        const answer = answers.get(asked);
        reply(
          answer === undefined
            ? { id: frame.id, ok: true, data: { status: 'failed', error: '没有这个编号' } }
            : { id: frame.id, ok: true, data: { status: 'done', answer, links: [] } },
        );
      }
    });
  });
  await new Promise((ok) => http.listen(port, '127.0.0.1', ok));
  const stop = async () => {
    for (const ws of wss.clients) ws.terminate();
    await new Promise((ok) => wss.close(() => ok()));
    await new Promise((ok) => http.close(() => ok()));
  };
  openServers.push(stop);
  return { seen, stop };
}

/** 等端口真的空出来，免得 Windows 上关闭后立刻 bind 抢不到。 */
async function waitPortFree(port) {
  const deadline = Date.now() + 3000;
  while (Date.now() <= deadline) {
    const refused = await new Promise((ok) => {
      const socket = new WebSocket('ws://127.0.0.1:' + port + '/gemini-client');
      const box = { done: false };
      socket.on('error', () => {
        if (box.done) return;
        box.done = true;
        ok(true);
      });
      socket.on('open', () => {
        if (box.done) return;
        box.done = true;
        socket.close();
        ok(false);
      });
    });
    if (refused) return;
    await new Promise((ok) => globalThis.setTimeout(ok, 50));
  }
  throw new Error('端口一直没空出来');
}

function connect(url) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url);
    boxes.set(ws, { frames: [], waiters: [] });
    ws.on('message', (data) => {
      const box = boxes.get(ws);
      if (box === undefined) return;
      let frame;
      try {
        frame = JSON.parse(Buffer.isBuffer(data) ? data.toString('utf8') : String(data));
      } catch {
        return;
      }
      const waiter = box.waiters.shift();
      if (waiter === undefined) box.frames.push(frame);
      else waiter(frame);
    });
    ws.on('error', () => undefined);
    ws.once('error', reject);
    ws.once('open', () => resolve(ws));
  });
}

async function nextFrame(ws, timeoutMs = 3000) {
  const box = boxes.get(ws);
  if (box === undefined) throw new Error('连接没有待读消息的队列');
  const deadline = Date.now() + timeoutMs;
  while (Date.now() <= deadline) {
    const frame = box.frames.shift();
    if (frame !== undefined) return frame;
    await new Promise((ok) => globalThis.setTimeout(ok, 10));
  }
  throw new Error('等帧超时');
}

/** 回答帧和取结果可能抢跑，等到 done 或超时。 */
async function waitDone(gateway, id, timeoutMs = 3000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() <= deadline) {
    const out = await gateway.result(id);
    if (out.status === 'done' || out.status === 'failed') return out;
    await new Promise((ok) => globalThis.setTimeout(ok, 10));
  }
  throw new Error('等结果超时');
}

describe('Gemini 连接器：端口被占时代问', () => {
  it('端口被占时 gemini_ask 走代问入口，gemini_result 也经它取回', async () => {
    const port = await freePort();
    const token = loadOrCreateToken(makeDirs().saveDir);
    const relay = await startFakeRelay(port, token);
    const { gateway } = await makeGateway(port, token);

    const asked = await gateway.ask('代问一句', true, 'search');
    expect(asked).toEqual({ id: '7' });
    // 占端口的先被探一次，认出是连接器才代问。
    expect(relay.seen[0]).toEqual({ id: 'probe', op: 'status' });
    expect(relay.seen[1]).toEqual({
      id: '1',
      op: 'ask',
      args: { prompt: '代问一句', deepResearch: true, site: 'search' },
    });

    const done = await gateway.result('7');
    expect(done).toEqual({ status: 'done', answer: '代问的回答', links: [] });
    expect(relay.seen[2]).toMatchObject({ op: 'result', args: { id: '7' } });
    expect(gateway.usingRelay()).toBe(true);
  });

  it('status() 经代问入口发 op status，回对端给的连接状态', async () => {
    const port = await freePort();
    const token = loadOrCreateToken(makeDirs().saveDir);
    const relay = await startFakeRelay(port, token);
    const { gateway } = await makeGateway(port, token);

    expect(await gateway.status()).toEqual({ connected: true, problem: '', version: '1.0.0' });
    expect(relay.seen[0]).toMatchObject({ op: 'status' });
    expect(gateway.usingRelay()).toBe(true);
  });

  it('占端口的一方退出后，下次调用再试占端口、换回本机 bridge', async () => {
    const port = await freePort();
    const token = loadOrCreateToken(makeDirs().saveDir);
    const relay = await startFakeRelay(port, token);
    const { gateway } = await makeGateway(port, token);
    expect(await gateway.ask('先代问一句')).toEqual({ id: '7' });

    await relay.stop();
    await waitPortFree(port);

    // 占端口的人走了：这次调用拿下端口，本机没扩展连上，回原有文案。
    expect(await gateway.ask('再来一句')).toEqual({
      status: 'failed',
      error: NOT_CONNECTED_ERROR,
    });
    expect(gateway.usingRelay()).toBe(false);

    // 端口上跑的就是本机 bridge：假扩展连上后能正常提问、取回回答。
    const extension = await connect('ws://127.0.0.1:' + port + '/gemini-bridge?token=' + token);
    extension.send(JSON.stringify({ type: 'hello', version: '1.0.0' }));
    expect(await nextFrame(extension)).toEqual({ type: 'hello-ok' });

    const asked = await gateway.ask('本机一句');
    expect(asked).toEqual({ id: '1' });
    expect(await nextFrame(extension)).toMatchObject({ type: 'ask', id: '1', prompt: '本机一句' });
    extension.send(JSON.stringify({ type: 'answer', id: '1', text: '本机的回答', links: [] }));
    expect(await waitDone(gateway, '1')).toMatchObject({
      status: 'done',
      answer: '本机的回答',
      links: [],
    });
    extension.close();
  });

  it('端口被别的程序占着、没指定端口：往后找空端口起本机连接器，记下端口，配对文件跟着写新端口', async () => {
    const port = await freePort();
    await occupyWithPlainServer(port);
    const dirs = makeDirs();
    const token = loadOrCreateToken(dirs.saveDir);
    const { gateway } = await makeGateway(port, token, dirs);
    // 换到后面的空端口起了本机连接器：没扩展连上，回原有文案；没走代问。
    expect(await gateway.ask('问一句')).toEqual({ status: 'failed', error: NOT_CONNECTED_ERROR });
    expect(gateway.usingRelay()).toBe(false);
    const moved = loadRecordedPort(dirs.saveDir);
    expect(moved).toBeGreaterThan(port);
    expect(moved).toBeLessThanOrEqual(port + PORT_FALLBACK_SPAN);
    expect(readFileSync(join(dirs.extensionDir, 'src', 'bootstrap.js'), 'utf8')).toContain(
      '127.0.0.1:' + moved + '/gemini-bridge',
    );
    // 下一个连接器照记录直接去新端口：认出那里是连接器，走代问，不再去碰被占的老端口。
    const { gateway: second } = await makeGateway(port, token, dirs);
    expect(await second.status()).toMatchObject({ connected: false });
    expect(second.usingRelay()).toBe(true);
  });

  it('显式指定的端口被别的程序占着：不换端口，直接说清是别的程序占着', async () => {
    const port = await freePort();
    await occupyWithPlainServer(port);
    const dirs = makeDirs();
    const { gateway } = await makeGateway(port, loadOrCreateToken(dirs.saveDir), {
      ...dirs,
      portFixed: true,
    });
    const asked = await gateway.ask('问一句');
    expect(asked.status).toBe('failed');
    expect(asked.error).toContain('端口 ' + port + ' 被别的程序占着');
    expect(await gateway.result('1')).toEqual({ status: 'failed', error: asked.error });
    expect(loadRecordedPort(dirs.saveDir)).toBeUndefined();
  });
});
