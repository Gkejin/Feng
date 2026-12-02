import { Buffer } from 'node:buffer';
import { timingSafeEqual } from 'node:crypto';
import { createServer } from 'node:http';
import { WebSocketServer } from 'ws';
import {
  BRIDGE_PATH,
  NOT_CONNECTED_ERROR,
  REJECT_CLOSE_CODE,
  saveAnswer,
  writeBootstrap,
} from './config.mjs';

const NORMAL_TIMEOUT_MS = 5 * 60 * 1000;
const DEEP_TIMEOUT_MS = 30 * 60 * 1000;
const WAITING_STEP = '等 Chrome 里的扩展连上';
const DISCONNECT_ERROR = '扩展断开了';
const CLOSE_ERROR = '连接器已关闭';

function isRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function tokenEquals(input, expected) {
  const a = Buffer.from(String(input ?? ''), 'utf8');
  const b = Buffer.from(expected, 'utf8');
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

function send(ws, payload) {
  if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(payload));
}

function readFrame(data) {
  try {
    const text = typeof data === 'string' ? data : data.toString('utf8');
    const payload = JSON.parse(text);
    if (isRecord(payload)) return payload;
  } catch {
    // 坏帧当作没收到，不回、不报错。
  }
  return null;
}

export async function createBridge(options) {
  const { port, extensionDir, saveDir, token } = options;
  const wss = new WebSocketServer({ noServer: true });
  const server = createServer();
  let current = null;
  let connected = false;
  let version = '';
  let seq = 0;
  let runningJob = null;
  let disposed = false;
  const jobs = [];
  const byId = new Map();

  const ready = new Promise((resolveReady) => {
    server.once('error', (error) => resolveReady(error));
    server.listen(port, '127.0.0.1', () => resolveReady(null));
  });
  const listenError = await ready;
  if (listenError !== null) {
    try {
      wss.close();
    } catch {
      /* 忽略 */
    }
    if (listenError.code === 'EADDRINUSE') throw new Error('已有一个 Gemini 连接器在跑');
    throw listenError;
  }
  server.on('error', () => undefined);
  try {
    writeBootstrap(extensionDir, port, token);
  } catch (error) {
    try {
      wss.close();
    } catch {
      /* 忽略 */
    }
    try {
      server.close();
    } catch {
      /* 忽略 */
    }
    throw error;
  }

  function pump() {
    if (disposed || runningJob !== null || !connected || current === null) return;
    const job = jobs.find((item) => item.status === 'queued');
    if (job === undefined) return;
    runningJob = job;
    job.status = 'running';
    job.step = '';
    const limit = job.deepResearch ? DEEP_TIMEOUT_MS : NORMAL_TIMEOUT_MS;
    job.timer = globalThis.setTimeout(() => {
      if (job.status === 'running') finish(job, 'failed', { error: 'timeout' });
    }, limit);
    send(current, {
      type: 'ask',
      id: job.id,
      prompt: job.prompt,
      deepResearch: job.deepResearch,
    });
  }

  function finish(job, status, fields) {
    if (job.timer !== undefined) {
      globalThis.clearTimeout(job.timer);
      job.timer = undefined;
    }
    job.status = status;
    if (typeof fields.step === 'string') job.step = fields.step;
    if (typeof fields.answer === 'string') job.answer = fields.answer;
    if (Array.isArray(fields.links)) job.links = fields.links;
    if (typeof fields.error === 'string') job.error = fields.error;
    if (typeof fields.file === 'string') job.file = fields.file;
    if (runningJob === job) runningJob = null;
    pump();
  }

  function ask(prompt, deepResearch = false) {
    if (typeof prompt !== 'string' || prompt.trim() === '') {
      return { status: 'failed', error: 'prompt 不能为空' };
    }
    if (!connected || current === null) {
      return { status: 'failed', error: NOT_CONNECTED_ERROR };
    }
    const id = String(++seq);
    const job = {
      id,
      prompt,
      deepResearch: deepResearch === true,
      status: 'queued',
      step: '',
      answer: '',
      links: [],
      error: '',
      file: '',
      timer: undefined,
    };
    byId.set(id, job);
    jobs.push(job);
    pump();
    return { id };
  }

  function result(id) {
    const job = byId.get(String(id));
    if (job === undefined) return { status: 'failed', error: '没有这个编号' };
    const out = { status: job.status };
    if ((job.status === 'queued' || job.status === 'running') && job.step !== '') {
      out.step = job.step;
    }
    if (job.status === 'done') {
      out.answer = job.answer;
      out.links = job.links;
      if (job.file !== '') out.file = job.file;
    } else if (job.status === 'failed') {
      out.error = job.error;
    }
    return out;
  }

  function isConnected() {
    return connected;
  }

  wss.on('connection', (ws) => {
    ws.on('message', (data) => {
      const payload = readFrame(data);
      if (payload === null) return;
      switch (payload['type']) {
        case 'hello':
          current = ws;
          connected = true;
          if (typeof payload['version'] === 'string') version = payload['version'];
          send(ws, { type: 'hello-ok' });
          pump();
          break;
        case 'ping':
          send(ws, { type: 'pong' });
          break;
        case 'progress':
          if (
            runningJob !== null &&
            payload['id'] === runningJob.id &&
            typeof payload['step'] === 'string'
          ) {
            runningJob.step = payload['step'];
          }
          break;
        case 'answer': {
          if (runningJob === null || payload['id'] !== runningJob.id) break;
          const answer = typeof payload['text'] === 'string' ? payload['text'] : '';
          const links = Array.isArray(payload['links']) ? payload['links'] : [];
          let file;
          try {
            file = saveAnswer(saveDir, {
              prompt: runningJob.prompt,
              answer,
              links,
              deepResearch: runningJob.deepResearch,
            });
          } catch (error) {
            finish(runningJob, 'failed', {
              error: '回答写文件失败：' + (error instanceof Error ? error.message : String(error)),
            });
            break;
          }
          finish(runningJob, 'done', { answer, links, file });
          break;
        }
        case 'error':
          if (runningJob !== null && payload['id'] === runningJob.id) {
            const reason = typeof payload['reason'] === 'string' ? payload['reason'] : '';
            finish(runningJob, 'failed', { error: reason !== '' ? reason : '扩展报错' });
          }
          break;
        default:
          break;
      }
    });
    const drop = () => {
      if (current !== ws) return;
      current = null;
      connected = false;
      for (const job of jobs) {
        if (job.status === 'queued') job.step = WAITING_STEP;
      }
      if (runningJob !== null) finish(runningJob, 'failed', { error: DISCONNECT_ERROR });
    };
    ws.on('close', drop);
    ws.on('error', drop);
  });

  server.on('upgrade', (req, socket, head) => {
    let pathOk = false;
    let tokenOk = false;
    let originOk = false;
    try {
      const url = new URL(req.url ?? '', 'http://127.0.0.1');
      pathOk = url.pathname === BRIDGE_PATH;
      tokenOk = tokenEquals(url.searchParams.get('token'), token);
      const origin = req.headers.origin;
      originOk =
        origin === undefined ||
        (typeof origin === 'string' && /^chrome-extension:\/\//i.test(origin));
    } catch {
      // 地址和头都不靠谱，按拒绝处理。
    }
    if (!pathOk || !tokenOk || !originOk) {
      wss.handleUpgrade(req, socket, head, (ws) => {
        ws.on('error', () => undefined);
        ws.close(REJECT_CLOSE_CODE);
      });
      return;
    }
    wss.handleUpgrade(req, socket, head, (ws) => wss.emit('connection', ws, req));
  });

  async function close() {
    if (disposed) return;
    disposed = true;
    for (const job of jobs) {
      if (job.timer !== undefined) {
        globalThis.clearTimeout(job.timer);
        job.timer = undefined;
      }
      if (job.status === 'queued' || job.status === 'running') {
        job.status = 'failed';
        job.error = CLOSE_ERROR;
      }
    }
    runningJob = null;
    for (const ws of wss.clients) {
      try {
        ws.terminate();
      } catch {
        /* 已经断了 */
      }
    }
    await new Promise((resolveClose) => {
      try {
        wss.close(() => resolveClose());
      } catch {
        resolveClose();
      }
    });
    await new Promise((resolveClose) => {
      try {
        server.close(() => resolveClose());
      } catch {
        resolveClose();
      }
    });
  }

  return {
    ask,
    result,
    isConnected,
    close,
    port,
    token,
    saveDir,
    extensionDir,
    version: () => version,
  };
}
