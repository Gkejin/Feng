import { Buffer } from 'node:buffer';
import { mkdtempSync, rmSync } from 'node:fs';
import { get as httpGet } from 'node:http';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { WebSocket } from 'ws';
import { afterEach, describe, expect, it } from 'vitest';
import { createBridge } from './bridge.mjs';
import {
  NOT_CONNECTED_ERROR,
  REJECT_CLOSE_CODE,
  loadOrCreateToken,
  loadPairedExtension,
} from './config.mjs';

const openBridges = [];
const tempDirs = [];
const boxes = new WeakMap();

afterEach(async () => {
  for (const bridge of openBridges.splice(0)) await bridge.close();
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

async function makeBridge() {
  const root = mkdtempSync(join(tmpdir(), 'gemini-client-'));
  tempDirs.push(root);
  const port = await freePort();
  const saveDir = join(root, 'save');
  const token = loadOrCreateToken(saveDir);
  const bridge = await createBridge({
    port,
    extensionDir: join(root, 'extension'),
    saveDir,
    token,
    // 临时端口上跑，显式打开写配对：生产默认只给占住 18765 的那个连接器写。
    writePairing: true,
    // 题号不带随机前缀，断言里直接写 1、2。
    session: '',
  });
  openBridges.push(bridge);
  return { bridge, port, token, saveDir };
}

function connect(url, headers) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url, headers === undefined ? undefined : { headers });
    boxes.set(ws, { frames: [], waiters: [] });
    ws.on('message', (data) => {
      const box = boxes.get(ws);
      if (box === undefined) return;
      const text = Buffer.isBuffer(data)
        ? data.toString('utf8')
        : Array.isArray(data)
          ? Buffer.concat(data).toString('utf8')
          : Buffer.from(data).toString('utf8');
      let frame;
      try {
        frame = JSON.parse(text);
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
  if (box === undefined) throw new Error('连接没有通知');
  const deadline = Date.now() + timeoutMs;
  while (Date.now() <= deadline) {
    const frame = box.frames.shift();
    if (frame !== undefined) return frame;
    await new Promise((ok) => globalThis.setTimeout(ok, 10));
  }
  throw new Error('等帧超时');
}

function closeCode(ws) {
  return new Promise((resolve) => ws.once('close', (code) => resolve(code)));
}

describe('Gemini 连接器：本机代问入口', () => {
  it('带对口令连 /gemini-client，提问转给假扩展、结果原路回', async () => {
    const ctx = await makeBridge();
    const extension = await connect(
      'ws://127.0.0.1:' + ctx.port + '/gemini-bridge?token=' + ctx.token,
    );
    extension.send(JSON.stringify({ type: 'hello', version: '1.0.0' }));
    expect(await nextFrame(extension)).toEqual({ type: 'hello-ok' });

    const client = await connect(
      'ws://127.0.0.1:' + ctx.port + '/gemini-client?token=' + ctx.token,
      { Origin: 'http://127.0.0.1:34567' },
    );

    client.send(JSON.stringify({ id: 'ask-1', op: 'ask', args: { prompt: '代问一句' } }));
    expect(await nextFrame(client)).toEqual({ id: 'ask-1', ok: true, data: { id: '1' } });
    expect(await nextFrame(extension)).toMatchObject({
      type: 'ask',
      id: '1',
      prompt: '代问一句',
    });

    client.send(JSON.stringify({ id: 'run-1', op: 'result', args: ['1'] }));
    expect(await nextFrame(client)).toMatchObject({
      id: 'run-1',
      ok: true,
      data: { status: 'running' },
    });

    extension.send(JSON.stringify({ type: 'answer', id: '1', text: '代问的回答', links: [] }));
    client.send(JSON.stringify({ id: 'done-1', op: 'result', args: { id: '1' } }));
    const done = await nextFrame(client);
    expect(done).toMatchObject({
      id: 'done-1',
      ok: true,
      data: { status: 'done', answer: '代问的回答', links: [] },
    });
    expect(done.data.file).toContain('代问一句');
  });

  it('扩展没连上时 GET / 在 1 秒内回非 200 和原因，不挂起', async () => {
    const ctx = await makeBridge();
    const startedAt = Date.now();
    const result = await new Promise((resolve, reject) => {
      const req = httpGet('http://127.0.0.1:' + ctx.port + '/', (res) => {
        let body = '';
        res.setEncoding('utf8');
        res.on('data', (chunk) => {
          body += chunk;
        });
        res.on('end', () => resolve({ status: res.statusCode, body }));
      });
      req.setTimeout(1000, () => req.destroy(new Error('GET / 一秒没回')));
      req.on('error', reject);
    });
    expect(result.status).toBeGreaterThanOrEqual(400);
    expect(Date.now() - startedAt).toBeLessThan(1000);
    expect(result.body).toContain(NOT_CONNECTED_ERROR);
  });

  it('扩展没连上时 ask 回现有的 NOT_CONNECTED_ERROR', async () => {
    const ctx = await makeBridge();
    const client = await connect(
      'ws://127.0.0.1:' + ctx.port + '/gemini-client?token=' + ctx.token,
    );
    client.send(JSON.stringify({ id: 'offline', op: 'ask', args: { prompt: '问一句' } }));
    expect(await nextFrame(client)).toEqual({
      id: 'offline',
      ok: false,
      error: NOT_CONNECTED_ERROR,
    });
  });

  it('status：扩展没连上时回 connected:false，不交题', async () => {
    const ctx = await makeBridge();
    const client = await connect(
      'ws://127.0.0.1:' + ctx.port + '/gemini-client?token=' + ctx.token,
      { Origin: 'http://127.0.0.1:34567' },
    );
    client.send(JSON.stringify({ id: 'st-1', op: 'status' }));
    expect(await nextFrame(client)).toEqual({
      id: 'st-1',
      ok: true,
      data: { connected: false, problem: '', version: '' },
    });
  });

  it('status：扩展连上后回 connected:true 和版本，不碰扩展，交题暴露的问题也报出来', async () => {
    const ctx = await makeBridge();
    const extension = await connect(
      'ws://127.0.0.1:' + ctx.port + '/gemini-bridge?token=' + ctx.token,
    );
    extension.send(JSON.stringify({ type: 'hello', version: '1.0.0' }));
    expect(await nextFrame(extension)).toEqual({ type: 'hello-ok' });

    const client = await connect(
      'ws://127.0.0.1:' + ctx.port + '/gemini-client?token=' + ctx.token,
      { Origin: 'http://127.0.0.1:34567' },
    );
    client.send(JSON.stringify({ id: 'st-2', op: 'status' }));
    expect(await nextFrame(client)).toEqual({
      id: 'st-2',
      ok: true,
      data: { connected: true, problem: '', version: '1.0.0' },
    });
    // 扩展那边一句都没收到：status 不提交题目。
    await expect(nextFrame(extension, 200)).rejects.toThrow();

    // 交题暴露的问题也经 status 报出来。
    const asked = ctx.bridge.ask('要登录的一句');
    expect(await nextFrame(extension)).toMatchObject({ type: 'ask', id: asked.id });
    extension.send(JSON.stringify({ type: 'error', id: asked.id, reason: 'not-logged-in' }));
    expect(await ctx.bridge.wait(asked.id, 3000)).toEqual({
      status: 'failed',
      error: 'not-logged-in',
    });
    expect(ctx.bridge.status()).toEqual({
      connected: true,
      problem: 'not-logged-in',
      version: '1.0.0',
    });
  });

  it('口令错 4001', async () => {
    const ctx = await makeBridge();
    const ws = await connect(
      'ws://127.0.0.1:' + ctx.port + '/gemini-client?token=' + encodeURIComponent('不对'),
    );
    expect(await closeCode(ws)).toBe(REJECT_CLOSE_CODE);
  });

  it('wait：回答写完当场返回 done 全文', async () => {
    const ctx = await makeBridge();
    const extension = await connect(
      'ws://127.0.0.1:' + ctx.port + '/gemini-bridge?token=' + ctx.token,
    );
    extension.send(JSON.stringify({ type: 'hello', version: '1.0.0' }));
    expect(await nextFrame(extension)).toEqual({ type: 'hello-ok' });

    const asked = ctx.bridge.ask('等一句回答');
    const waiting = ctx.bridge.wait(asked.id, 5000);
    expect(await nextFrame(extension)).toMatchObject({ type: 'ask', id: asked.id });
    extension.send(
      JSON.stringify({ type: 'answer', id: asked.id, text: '写完了的全文', links: [] }),
    );
    const done = await waiting;
    expect(done).toMatchObject({ status: 'done', answer: '写完了的全文', links: [] });
    expect(done.file).toContain('等一句回答');
  });

  it('wait：扩展报错当场返回 failed 和原因', async () => {
    const ctx = await makeBridge();
    const extension = await connect(
      'ws://127.0.0.1:' + ctx.port + '/gemini-bridge?token=' + ctx.token,
    );
    extension.send(JSON.stringify({ type: 'hello', version: '1.0.0' }));
    expect(await nextFrame(extension)).toEqual({ type: 'hello-ok' });

    const asked = ctx.bridge.ask('会出错的一句');
    const waiting = ctx.bridge.wait(asked.id, 5000);
    expect(await nextFrame(extension)).toMatchObject({ type: 'ask', id: asked.id });
    extension.send(JSON.stringify({ type: 'error', id: asked.id, reason: '页面没登录' }));
    expect(await waiting).toEqual({ status: 'failed', error: '页面没登录' });
  });

  it('wait：等满上限还没好就返回 running，让调用方再调', async () => {
    const ctx = await makeBridge();
    const extension = await connect(
      'ws://127.0.0.1:' + ctx.port + '/gemini-bridge?token=' + ctx.token,
    );
    extension.send(JSON.stringify({ type: 'hello', version: '1.0.0' }));
    expect(await nextFrame(extension)).toEqual({ type: 'hello-ok' });

    const asked = ctx.bridge.ask('还在写的一句');
    const startedAt = Date.now();
    expect(await ctx.bridge.wait(asked.id, 150)).toEqual({ status: 'running' });
    expect(Date.now() - startedAt).toBeLessThan(5000);
    // 到点回来不是失败：job 还在跑，再调一次 wait 照样能等到。
    expect(await nextFrame(extension)).toMatchObject({ type: 'ask', id: asked.id });
  });

  it('wait：代问那条路（op wait）回答写完原路回全文', async () => {
    const ctx = await makeBridge();
    const extension = await connect(
      'ws://127.0.0.1:' + ctx.port + '/gemini-bridge?token=' + ctx.token,
    );
    extension.send(JSON.stringify({ type: 'hello', version: '1.0.0' }));
    expect(await nextFrame(extension)).toEqual({ type: 'hello-ok' });

    const client = await connect(
      'ws://127.0.0.1:' + ctx.port + '/gemini-client?token=' + ctx.token,
      { Origin: 'http://127.0.0.1:34567' },
    );
    client.send(JSON.stringify({ id: 'ask-1', op: 'ask', args: { prompt: '代问等一句' } }));
    expect(await nextFrame(client)).toEqual({ id: 'ask-1', ok: true, data: { id: '1' } });
    client.send(JSON.stringify({ id: 'wait-1', op: 'wait', args: { id: '1', maxWaitMs: 5000 } }));
    expect(await nextFrame(extension)).toMatchObject({ type: 'ask', id: '1' });
    extension.send(JSON.stringify({ type: 'answer', id: '1', text: '代问的全文', links: [] }));
    expect(await nextFrame(client)).toMatchObject({
      id: 'wait-1',
      ok: true,
      data: { status: 'done', answer: '代问的全文', links: [] },
    });
  });

  it('来源不是 127.0.0.1 也 4001', async () => {
    const ctx = await makeBridge();
    const ws = await connect('ws://127.0.0.1:' + ctx.port + '/gemini-client?token=' + ctx.token, {
      Origin: 'http://localhost:34567',
    });
    expect(await closeCode(ws)).toBe(REJECT_CLOSE_CODE);
  });
});

describe('Gemini 连接器：扩展来源配对', () => {
  const EXT_A = 'chrome-extension://aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
  const EXT_B = 'chrome-extension://bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';

  function bridgeUrl(port, token) {
    return 'ws://127.0.0.1:' + port + '/gemini-bridge?token=' + encodeURIComponent(token);
  }

  it('首次配对记下来源扩展编号', async () => {
    const ctx = await makeBridge();
    expect(loadPairedExtension(ctx.saveDir)).toBeUndefined();
    await connect(bridgeUrl(ctx.port, ctx.token), { Origin: EXT_A });
    expect(loadPairedExtension(ctx.saveDir)).toEqual({ token: ctx.token, extensionId: EXT_A });
  });

  it('同编号再连放行', async () => {
    const ctx = await makeBridge();
    await connect(bridgeUrl(ctx.port, ctx.token), { Origin: EXT_A });
    const again = await connect(bridgeUrl(ctx.port, ctx.token), { Origin: EXT_A });
    again.send(JSON.stringify({ type: 'hello', version: '1.0.0' }));
    expect(await nextFrame(again)).toEqual({ type: 'hello-ok' });
    expect(loadPairedExtension(ctx.saveDir)).toEqual({ token: ctx.token, extensionId: EXT_A });
  });

  it('异编号带对口令被拒', async () => {
    const ctx = await makeBridge();
    await connect(bridgeUrl(ctx.port, ctx.token), { Origin: EXT_A });
    const other = await connect(bridgeUrl(ctx.port, ctx.token), { Origin: EXT_B });
    expect(await closeCode(other)).toBe(REJECT_CLOSE_CODE);
    expect(loadPairedExtension(ctx.saveDir)).toEqual({ token: ctx.token, extensionId: EXT_A });
  });

  it('换口令后新编号放行', async () => {
    const ctx = await makeBridge();
    await connect(bridgeUrl(ctx.port, ctx.token), { Origin: EXT_A });
    const nextToken = ctx.token + '-new';
    const nextPort = await freePort();
    const bridge = await createBridge({
      port: nextPort,
      extensionDir: join(ctx.saveDir, 'extension-new'),
      saveDir: ctx.saveDir,
      token: nextToken,
      writePairing: true,
    });
    openBridges.push(bridge);
    const accepted = await connect(bridgeUrl(nextPort, nextToken), { Origin: EXT_B });
    accepted.send(JSON.stringify({ type: 'hello', version: '1.0.0' }));
    expect(await nextFrame(accepted)).toEqual({ type: 'hello-ok' });
    expect(loadPairedExtension(ctx.saveDir)).toEqual({ token: nextToken, extensionId: EXT_B });
  });
});
