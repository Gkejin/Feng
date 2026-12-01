/**
 * 「Gemini 网页版」插件后端：本轮只做连接与配对，不做交题。
 * 在 127.0.0.1 的随机端口上开 WebSocket：扩展带口令连 /gemini-bridge，
 * 口令恒定时间比较，路径或口令不对的连接一律 4001 关掉。
 * 口令只写进不进 Git 的引导文件，不进日志。
 */
import { Buffer } from 'node:buffer';
import { createServer } from 'node:http';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSocketServer } from 'ws';

export const GEMINI_BRIDGE_PATH = '/gemini-bridge';
export const REJECT_CLOSE_CODE = 4001;
export const TOKEN_BYTES = 32;

const BOOTSTRAP_FILE = fileURLToPath(new URL('../extension/src/bootstrap.js', import.meta.url));
const BOOTSTRAP_DIR = dirname(BOOTSTRAP_FILE);

/** 恒定时间比较口令；长度不等直接不等，口令本身是定长的。 */
function tokenEquals(input, expected) {
  const a = Buffer.from(String(input ?? ''), 'utf8');
  const b = Buffer.from(expected, 'utf8');
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

function send(ws, payload) {
  if (ws.readyState === ws.OPEN) {
    ws.send(JSON.stringify(payload));
  }
}

function readFrame(data) {
  try {
    const payload = JSON.parse(typeof data === 'string' ? data : data.toString('utf8'));
    if (payload !== null && typeof payload === 'object' && !Array.isArray(payload)) {
      return payload;
    }
  } catch {
    // 坏帧当作没收到，不回、不报错。
  }
  return null;
}

export default function apply(ctx, resources) {
  const token = randomBytes(TOKEN_BYTES).toString('hex');
  // 引导文件落在插件自己的目录里，写盘一律走基座下发的 ctx.fs，不直接碰 fs。
  const bootstrapFs = ctx.fs();

  // 引导文件写不出去扩展就连不上：记下原因，在状态里明说，不静默吞掉。
  let bootstrapError = '';

  // 当前连接状态：未连接 / 已连接，顺带记下扩展在 hello 里报来的版本。
  let current = null;
  let connected = false;
  let version = '';

  const wss = new WebSocketServer({ noServer: true });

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
          break;
        case 'ping':
          send(ws, { type: 'pong' });
          break;
        case 'ask':
          // 本轮不做交题：明确回「还没做」，别让扩展干等。
          if (typeof payload['id'] === 'string') {
            send(ws, { type: 'error', id: payload['id'], reason: '还没做' });
          } else {
            send(ws, { type: 'error', reason: '还没做' });
          }
          break;
        default:
          break;
      }
    });
    const drop = () => {
      if (current === ws) {
        current = null;
        connected = false;
      }
    };
    ws.on('close', drop);
    ws.on('error', drop);
  });

  const server = createServer();
  server.on('upgrade', (req, socket, head) => {
    let pathOk;
    let tokenOk;
    try {
      const url = new URL(req.url ?? '', 'http://127.0.0.1');
      pathOk = url.pathname === GEMINI_BRIDGE_PATH;
      tokenOk = tokenEquals(url.searchParams.get('token'), token);
    } catch {
      pathOk = false;
      tokenOk = false;
    }
    if (!pathOk || !tokenOk) {
      // 先接住这条连接再 4001 关掉，客户端能明确知道是被拒的，不是网络断了。
      wss.handleUpgrade(req, socket, head, (ws) => {
        ws.close(REJECT_CLOSE_CODE);
      });
      return;
    }
    wss.handleUpgrade(req, socket, head, (ws) => wss.emit('connection', ws, req));
  });

  /** 先建出 extension/src，再把地址和口令写进引导文件；两步都异步。 */
  async function writeBootstrap(port) {
    const bootstrap =
      "self.FENG_BRIDGE = { url: 'ws://127.0.0.1:" +
      port +
      GEMINI_BRIDGE_PATH +
      "', token: '" +
      token +
      "' };";
    try {
      await bootstrapFs.mkdir(BOOTSTRAP_DIR, { recursive: true });
      await bootstrapFs.writeText(BOOTSTRAP_FILE, bootstrap);
    } catch (error) {
      bootstrapError = error instanceof Error ? error.message : String(error);
    }
  }

  // 随机端口要等 listen 之后才知道，端口定了再把引导文件写进扩展目录。
  server.listen(0, '127.0.0.1', () => {
    const address = server.address();
    const port = typeof address === 'object' && address !== null ? address.port : 0;
    void writeBootstrap(port);
  });

  const service = {
    status: () => ({
      state: connected ? '已连接' : '未连接',
      version,
      ...(bootstrapError === '' ? {} : { bootstrapError }),
    }),
    // 交题这轮还没做，先明确报错，不做任何页面操作。
    ask: () => ({ ok: false, reason: '还没做' }),
  };

  const stopProvide =
    isRecord(resources) && typeof resources.provide === 'function'
      ? resources.provide('service', service)
      : null;

  let disposed = false;
  return () => {
    if (disposed) return;
    disposed = true;
    for (const ws of wss.clients) {
      try {
        ws.terminate();
      } catch {
        // 已经断了的连接，忽略。
      }
    }
    try {
      wss.close();
    } catch {
      // 重复释放不再动它。
    }
    try {
      server.close();
    } catch {
      // 同上。
    }
    if (isRecord(stopProvide) && typeof stopProvide.dispose === 'function') {
      stopProvide.dispose();
    }
  };
}

function isRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
