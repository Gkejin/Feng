import { Buffer } from 'node:buffer';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { WebSocket } from 'ws';
import { afterEach, describe, expect, it } from 'vitest';
import { createBridge } from './bridge.mjs';
import { NOT_CONNECTED_ERROR, REJECT_CLOSE_CODE, loadOrCreateToken } from './config.mjs';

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
  });
  openBridges.push(bridge);
  return { bridge, port, token };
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
  if (box === undefined) throw new Error('连接没有收件箱');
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

  it('口令错 4001', async () => {
    const ctx = await makeBridge();
    const ws = await connect(
      'ws://127.0.0.1:' + ctx.port + '/gemini-client?token=' + encodeURIComponent('不对'),
    );
    expect(await closeCode(ws)).toBe(REJECT_CLOSE_CODE);
  });

  it('来源不是 127.0.0.1 也 4001', async () => {
    const ctx = await makeBridge();
    const ws = await connect('ws://127.0.0.1:' + ctx.port + '/gemini-client?token=' + ctx.token, {
      Origin: 'http://localhost:34567',
    });
    expect(await closeCode(ws)).toBe(REJECT_CLOSE_CODE);
  });
});
