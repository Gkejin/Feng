import { Buffer } from 'node:buffer';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { WebSocket } from 'ws';
import { afterEach, describe, expect, it } from 'vitest';
import {
  ASK_FILE_TYPE,
  CHUNK_BYTES,
  FILES_FEATURE,
  FRAME_MAX_BYTES,
  MAX_FILES,
  MAX_FILE_BYTES,
  MAX_TOTAL_BYTES,
  checkFiles,
  chunkCount,
  describeLimits,
  fileFrames,
  fileMeta,
  uploadAllowanceMs,
} from './attachments.mjs';
import { createBridge } from './bridge.mjs';
import { loadOrCreateToken } from './config.mjs';

const openBridges = [];
const openSockets = [];
const tempDirs = [];
const boxes = new WeakMap();

afterEach(async () => {
  for (const ws of openSockets.splice(0)) ws.terminate();
  for (const bridge of openBridges.splice(0)) await bridge.close();
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
  }
});

function tempDir() {
  const dir = mkdtempSync(join(tmpdir(), 'gemini-attach-'));
  tempDirs.push(dir);
  return dir;
}

/** 在临时目录写一个指定大小的文件，内容按字节序号填，拼回来能逐字节比对。 */
function makeFile(dir, name, size) {
  const data = Buffer.alloc(size);
  for (let i = 0; i < size; i += 1) data[i] = i % 251;
  const path = join(dir, name);
  writeFileSync(path, data);
  return { path, data };
}

async function freePort() {
  const server = createServer();
  await new Promise((ok) => server.listen(0, '127.0.0.1', ok));
  const address = server.address();
  if (address === null || typeof address === 'string') throw new Error('没拿到空闲端口');
  const port = address.port;
  await new Promise((ok) => server.close(() => ok()));
  return port;
}

async function makeBridge(extra = {}) {
  const root = tempDir();
  const port = await freePort();
  const saveDir = join(root, 'save');
  const token = loadOrCreateToken(saveDir);
  const bridge = await createBridge({
    port,
    extensionDir: join(root, 'extension'),
    saveDir,
    token,
    writePairing: true,
    session: '',
    ...extra,
  });
  openBridges.push(bridge);
  return { bridge, port, token, root };
}

function connect(url, headers) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url, headers === undefined ? undefined : { headers });
    boxes.set(ws, { frames: [], sizes: [] });
    openSockets.push(ws);
    ws.on('message', (data) => {
      const box = boxes.get(ws);
      if (box === undefined) return;
      const text = Buffer.isBuffer(data) ? data.toString('utf8') : Buffer.from(data).toString();
      box.sizes.push(Buffer.byteLength(text, 'utf8'));
      try {
        box.frames.push(JSON.parse(text));
      } catch {
        /* 不是 JSON 的帧不管 */
      }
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

/** 假扩展连上并握手；features 不给就是不认附件的老扩展。 */
async function fakeExtension(ctx, features) {
  const ws = await connect('ws://127.0.0.1:' + ctx.port + '/gemini-bridge?token=' + ctx.token);
  const hello = { type: 'hello', version: '1.0.0' };
  if (features !== undefined) hello.features = features;
  ws.send(JSON.stringify(hello));
  expect(await nextFrame(ws)).toEqual({ type: 'hello-ok' });
  return ws;
}

async function waitStatus(bridge, id, status) {
  const deadline = Date.now() + 3000;
  while (Date.now() <= deadline) {
    const result = bridge.result(id);
    if (result.status === status) return result;
    await new Promise((ok) => globalThis.setTimeout(ok, 10));
  }
  throw new Error('等不到状态 ' + status);
}

describe('Gemini 附件：限制和校验', () => {
  it('限制常量自洽：每段转成帧后不超过单条上限，单个不超过总量', () => {
    expect(MAX_FILES).toBe(10);
    expect(MAX_FILE_BYTES).toBeLessThanOrEqual(MAX_TOTAL_BYTES);
    // base64 膨胀 4/3，再留帧头的余量。
    expect(Math.ceil(CHUNK_BYTES / 3) * 4 + 256).toBeLessThan(FRAME_MAX_BYTES);
  });

  it('工具说明写清个数、大小和两站各认哪些类型', () => {
    const text = describeLimits();
    expect(text).toContain('一次最多 10 个');
    expect(text).toContain('单个不超过 50 MB');
    expect(text).toContain('加起来不超过 100 MB');
    expect(text).toContain('search 站只认：png、jpg、jpeg、webp、gif、pdf');
  });

  it('不带附件或空数组：放行，没有附件', () => {
    expect(checkFiles(undefined, 'gemini')).toEqual({ ok: true, files: [] });
    expect(checkFiles([], 'gemini')).toEqual({ ok: true, files: [] });
  });

  it('合格的附件：回名字、大小、类型', () => {
    const dir = tempDir();
    const { path } = makeFile(dir, '规范.pdf', 10);
    expect(checkFiles([path], 'gemini')).toEqual({
      ok: true,
      files: [{ path, name: '规范.pdf', size: 10, mime: 'application/pdf' }],
    });
  });

  it('超出个数、不是数组、相对路径、不认的类型、找不到、文件夹、空文件：当场报中文原因', () => {
    const dir = tempDir();
    const { path } = makeFile(dir, 'a.png', 4);
    const empty = makeFile(dir, 'empty.txt', 0).path;
    const folder = join(dir, 'folder.txt');
    mkdirSync(folder);
    const cases = [
      [new Array(MAX_FILES + 1).fill(path), 'gemini', '附件太多'],
      ['不是数组', 'gemini', 'files 要是文件路径的数组'],
      [['a.png'], 'gemini', '要写绝对路径'],
      [[join(dir, 'x.exe')], 'gemini', '类型 .exe 传不了'],
      [[join(dir, 'notes.txt')], 'search', '谷歌搜索 AI 模式这里只认'],
      [[join(dir, 'missing.pdf')], 'gemini', '找不到或读不了'],
      [[folder], 'gemini', '不是文件'],
      [[empty], 'gemini', '是空文件'],
    ];
    for (const [input, site, error] of cases) {
      const result = checkFiles(input, site);
      expect(result.ok).toBe(false);
      expect(result.error).toContain(error);
    }
  });

  it('单个超过上限、加起来超过上限：报错写明上限', () => {
    const dir = tempDir();
    const big = join(dir, 'big.mp4');
    writeFileSync(big, Buffer.alloc(MAX_FILE_BYTES + 1));
    expect(checkFiles([big], 'gemini').error).toContain('单个附件最多 50 MB');
    const half = join(dir, 'half.mp4');
    writeFileSync(half, Buffer.alloc(MAX_FILE_BYTES));
    const result = checkFiles([half, half, half], 'gemini');
    expect(result.error).toContain('附件加起来超过 100 MB');
  });

  it('上传时限按大小加，最多 10 分钟', () => {
    expect(uploadAllowanceMs(0)).toBe(60_000);
    expect(uploadAllowanceMs(10 * 1024 * 1024)).toBe(120_000);
    expect(uploadAllowanceMs(MAX_TOTAL_BYTES)).toBe(600_000);
  });
});

describe('Gemini 附件：分段', () => {
  it('大文件切成多段，每段都在单条上限以内，拼回来和原文件一样', () => {
    const data = Buffer.alloc(CHUNK_BYTES * 2 + 5, 7);
    data[0] = 1;
    data[data.length - 1] = 9;
    const frames = fileFrames('3', 1, data);
    expect(frames).toHaveLength(3);
    expect(chunkCount(data.length)).toBe(3);
    const parts = frames.map((text) => {
      expect(Buffer.byteLength(text, 'utf8')).toBeLessThanOrEqual(FRAME_MAX_BYTES);
      const frame = JSON.parse(text);
      expect(frame).toMatchObject({ type: ASK_FILE_TYPE, id: '3', file: 1 });
      return Buffer.from(frame.data, 'base64');
    });
    expect(Buffer.concat(parts).equals(data)).toBe(true);
    expect(frames.map((text) => JSON.parse(text).seq)).toEqual([0, 1, 2]);
  });

  it('发给扩展的清单只带名字、类型、大小、段数', () => {
    expect(
      fileMeta({ path: '/x/a.png', name: 'a.png', size: CHUNK_BYTES + 1, mime: 'image/png' }),
    ).toEqual({ name: 'a.png', mime: 'image/png', size: CHUNK_BYTES + 1, chunks: 2 });
  });
});

describe('Gemini 附件：连接器派题', () => {
  it('认附件的扩展：先收带清单的 ask，再按段收齐附件，每条都不超上限', async () => {
    const ctx = await makeBridge();
    const extension = await fakeExtension(ctx, [FILES_FEATURE]);
    const dir = tempDir();
    const shot = makeFile(dir, 'shot.png', CHUNK_BYTES + 100);
    const spec = makeFile(dir, 'spec.md', 30);

    expect(ctx.bridge.ask('看图对规范', false, 'gemini', [shot.path, spec.path])).toEqual({
      id: '1',
    });
    const ask = await nextFrame(extension);
    expect(ask).toMatchObject({ type: 'ask', id: '1', prompt: '看图对规范' });
    expect(ask.files).toEqual([
      { name: 'shot.png', mime: 'image/png', size: CHUNK_BYTES + 100, chunks: 2 },
      { name: 'spec.md', mime: 'text/markdown', size: 30, chunks: 1 },
    ]);
    expect(ask.uploadTimeoutMs).toBe(uploadAllowanceMs(CHUNK_BYTES + 130));

    const chunks = [
      await nextFrame(extension),
      await nextFrame(extension),
      await nextFrame(extension),
    ];
    expect(chunks.map((frame) => [frame.type, frame.id, frame.file, frame.seq])).toEqual([
      [ASK_FILE_TYPE, '1', 0, 0],
      [ASK_FILE_TYPE, '1', 0, 1],
      [ASK_FILE_TYPE, '1', 1, 0],
    ]);
    const first = Buffer.concat(chunks.slice(0, 2).map((f) => Buffer.from(f.data, 'base64')));
    expect(first.equals(shot.data)).toBe(true);
    expect(Buffer.from(chunks[2].data, 'base64').equals(spec.data)).toBe(true);
    for (const size of boxes.get(extension).sizes)
      expect(size).toBeLessThanOrEqual(FRAME_MAX_BYTES);

    extension.send(JSON.stringify({ type: 'answer', id: '1', text: '对上了', links: [] }));
    const done = await waitStatus(ctx.bridge, '1', 'done');
    expect(done.answer).toBe('对上了');
  });

  it('超出限制：当场报错，不排队也不发给扩展', async () => {
    const ctx = await makeBridge();
    const extension = await fakeExtension(ctx, [FILES_FEATURE]);
    const result = ctx.bridge.ask('看看', false, 'gemini', ['relative.png']);
    expect(result.status).toBe('failed');
    expect(result.error).toContain('要写绝对路径');
    await new Promise((ok) => globalThis.setTimeout(ok, 50));
    expect(boxes.get(extension).frames).toEqual([]);
  });

  it('不认附件的老扩展：带附件的题判失败、写明要重启 Chrome，不只发提示词', async () => {
    const ctx = await makeBridge();
    const extension = await fakeExtension(ctx);
    const { path } = makeFile(tempDir(), 'a.png', 8);
    expect(ctx.bridge.ask('看图', false, 'gemini', [path])).toEqual({ id: '1' });
    const failed = await waitStatus(ctx.bridge, '1', 'failed');
    expect(failed.error).toContain('不认附件');
    expect(failed.error).toContain('重启一次 Chrome');
    await new Promise((ok) => globalThis.setTimeout(ok, 50));
    expect(boxes.get(extension).frames.filter((frame) => frame.type === 'ask')).toEqual([]);
  });

  it('交题后文件被删：轮到派题时判失败，写明读不出来，不派半截题', async () => {
    const ctx = await makeBridge({ maxTabs: 1 });
    const extension = await fakeExtension(ctx, [FILES_FEATURE]);
    const { path } = makeFile(tempDir(), 'a.png', 8);
    // 先占住唯一的标签页，带附件的这件排在后面。
    expect(ctx.bridge.ask('先问一句')).toEqual({ id: '1' });
    expect(await nextFrame(extension)).toMatchObject({ type: 'ask', id: '1' });
    expect(ctx.bridge.ask('看图', false, 'gemini', [path])).toEqual({ id: '2' });
    rmSync(path);

    extension.send(JSON.stringify({ type: 'answer', id: '1', text: '好', links: [] }));
    const failed = await waitStatus(ctx.bridge, '2', 'failed');
    expect(failed.error).toContain('读不出来');
    await new Promise((ok) => globalThis.setTimeout(ok, 50));
    expect(boxes.get(extension).frames.filter((frame) => frame.id === '2')).toEqual([]);
  });

  it('扩展报附件上传失败：这件判失败，原因原样带回', async () => {
    const ctx = await makeBridge();
    const extension = await fakeExtension(ctx, [FILES_FEATURE]);
    const { path } = makeFile(tempDir(), 'a.pdf', 8);
    ctx.bridge.ask('读一下', false, 'gemini', [path]);
    expect(await nextFrame(extension)).toMatchObject({ type: 'ask', id: '1' });
    expect(await nextFrame(extension)).toMatchObject({ type: ASK_FILE_TYPE, id: '1' });
    const reason = 'attach-failed：页面提示附件上传失败（上传失败）';
    extension.send(JSON.stringify({ type: 'error', id: '1', reason }));
    const failed = await waitStatus(ctx.bridge, '1', 'failed');
    expect(failed.error).toContain(reason);
  });

  it('本机代问入口：带附件的题转给扩展，状态探针报认附件', async () => {
    const ctx = await makeBridge();
    const extension = await fakeExtension(ctx, [FILES_FEATURE]);
    const client = await connect(
      'ws://127.0.0.1:' + ctx.port + '/gemini-client?token=' + ctx.token,
      { Origin: 'http://127.0.0.1:34567' },
    );
    client.send(JSON.stringify({ id: 's', op: 'status', withConnectorVersion: true }));
    const status = await nextFrame(client);
    expect(status.data.features).toEqual([FILES_FEATURE]);

    const { path } = makeFile(tempDir(), 'a.png', 8);
    client.send(JSON.stringify({ id: 'a', op: 'ask', args: { prompt: '看图', files: [path] } }));
    expect(await nextFrame(client)).toEqual({ id: 'a', ok: true, data: { id: '1' } });
    const ask = await nextFrame(extension);
    expect(ask.files).toEqual([{ name: 'a.png', mime: 'image/png', size: 8, chunks: 1 }]);
  });
});
