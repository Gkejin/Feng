import { WebSocket } from 'ws';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { createBridge } from './bridge.mjs';
import {
  DEFAULT_PORT,
  DEFAULT_SITE,
  NOT_CONNECTED_ERROR,
  PORT_FALLBACK_SPAN,
  loadRecordedPort,
  saveRecordedPort,
} from './config.mjs';
import { TOOLS } from './mcp.mjs';

/** 老版 bridge.mjs 占端口失败时抛的原文（新版带 EADDRINUSE 代号）。 */
const BUSY_MESSAGE = '已有一个 Gemini 连接器在跑';
const CLIENT_PATH = '/gemini-client';
// 探一下端口上是不是认这份口令的 Gemini 连接器：问一句 status，这么久不回就当是别的程序。
const PROBE_TIMEOUT_MS = 2000;
const CLOSED_ERROR = '连接器已关闭';
const REQUEST_TIMEOUT_MS = 30 * 1000;
// 一次 wait 最多等 9 分钟（低于客户端每次工具调用的上限），到点没好就回 running 让调用方再调。
const WAIT_MAX_MINUTES = 9;
const WAIT_DEFAULT_MINUTES = 5;
// 代问那条路要给对端的等待留出比自己的等待更宽的回执时间。
const WAIT_SLACK_MS = 10 * 1000;

function clampWaitMinutes(value) {
  const minutes = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(minutes) || minutes <= 0) return WAIT_DEFAULT_MINUTES;
  return Math.min(Math.max(minutes, 1), WAIT_MAX_MINUTES);
}

function isPortBusy(error) {
  if (typeof error !== 'object' || error === null) return false;
  if (error.code === 'EADDRINUSE') return true;
  return error.message === BUSY_MESSAGE;
}

function parseFrame(data) {
  try {
    const text = typeof data === 'string' ? data : data.toString('utf8');
    const payload = JSON.parse(text);
    if (typeof payload === 'object' && payload !== null && !Array.isArray(payload)) return payload;
  } catch {
    // 坏帧当作没收到，不回、不报错。
  }
  return null;
}

function toResult(reply) {
  if (reply['ok'] === true) return reply['data'];
  const error = reply['error'];
  return {
    status: 'failed',
    error: typeof error === 'string' && error !== '' ? error : NOT_CONNECTED_ERROR,
  };
}

/** status 一律回同一形状：对端答不上来就按没连上，原文当问题。 */
function toStatus(reply) {
  if (reply['ok'] === true) {
    const data = asRecord(reply['data']);
    return {
      connected: data['connected'] === true,
      problem: typeof data['problem'] === 'string' ? data['problem'] : '',
      version: typeof data['version'] === 'string' ? data['version'] : '',
    };
  }
  const error = reply['error'];
  return {
    connected: false,
    problem: typeof error === 'string' && error !== '' ? error : NOT_CONNECTED_ERROR,
    version: '',
  };
}

/**
 * 连接器的门面：能占住端口就用本机 bridge；端口被占就以客户端身份连对方的 /gemini-client 代问。
 * 每次调用都先试一次占端口，占端口的一方退出后，下一次调用就换回本机 bridge。
 */
export function createGateway(options) {
  const pending = new Map();
  let local = null;
  let socket = null;
  let opening = null;
  let seq = 0;
  let disposed = false;
  // 代问连的端口：占端口的那个连接器在哪个端口，就连哪个（默认端口被占时它可能换过）。
  let relayPort = options.port;
  // 端口被别的程序占着、又没有连接器可代问时的原因；有值就直接回它，不再说成「扩展没连上」。
  let portTaken = '';

  /** 端口记录放哪：和连接器的口令、配对同一处（没给 stateDir 时连接器用 saveDir，这里跟着走）。 */
  function stateDirOf() {
    if (typeof options.stateDir === 'string' && options.stateDir !== '') return options.stateDir;
    if (typeof options.saveDir === 'string' && options.saveDir !== '') return options.saveDir;
    return '';
  }

  function recordedPort() {
    const dir = stateDirOf();
    return dir === '' ? undefined : loadRecordedPort(dir);
  }

  function recordPort(port) {
    const dir = stateDirOf();
    if (dir === '') return;
    try {
      saveRecordedPort(dir, port);
    } catch {
      /* 记不下来：这次照样能用，只是别的连接器下回还得自己找 */
    }
  }

  /** 端口上是不是认这份口令的 Gemini 连接器：连 /gemini-client 问一句 status，回了才算。 */
  function probeConnector(port) {
    return new Promise((resolveProbe) => {
      let done = false;
      let ws = null;
      let timer;
      const finish = (ok) => {
        if (done) return;
        done = true;
        globalThis.clearTimeout(timer);
        try {
          ws?.close();
        } catch {
          /* 已经断了 */
        }
        resolveProbe(ok);
      };
      timer = globalThis.setTimeout(() => finish(false), PROBE_TIMEOUT_MS);
      try {
        ws = new WebSocket(
          'ws://127.0.0.1:' + port + CLIENT_PATH + '?token=' + encodeURIComponent(options.token),
        );
      } catch {
        finish(false);
        return;
      }
      ws.on('error', () => finish(false));
      ws.on('close', () => finish(false));
      ws.once('open', () => {
        try {
          ws.send(JSON.stringify({ id: 'probe', op: 'status' }));
        } catch {
          finish(false);
        }
      });
      ws.on('message', (data) => {
        const frame = parseFrame(data);
        if (frame !== null && frame['id'] === 'probe') finish(true);
      });
    });
  }

  function settlePending(error) {
    for (const id of Array.from(pending.keys())) {
      const waiter = pending.get(id);
      pending.delete(id);
      if (waiter !== undefined) waiter({ ok: false, error });
    }
  }

  function dropRelay() {
    const ws = socket;
    socket = null;
    if (ws === null) return;
    try {
      ws.close();
    } catch {
      /* 已经断了 */
    }
  }

  function openRelay() {
    return new Promise((resolveOpen, rejectOpen) => {
      const url =
        'ws://127.0.0.1:' + relayPort + CLIENT_PATH + '?token=' + encodeURIComponent(options.token);
      const ws = new WebSocket(url);
      socket = ws;
      let opened = false;
      ws.on('message', (data) => {
        const frame = parseFrame(data);
        if (frame === null) return;
        const id = String(frame['id']);
        const waiter = pending.get(id);
        if (waiter === undefined) return;
        pending.delete(id);
        waiter(frame);
      });
      ws.on('error', () => undefined);
      ws.once('open', () => {
        opened = true;
        resolveOpen(ws);
      });
      ws.once('error', (error) => {
        if (socket === ws) socket = null;
        if (!opened) rejectOpen(error);
      });
      ws.on('close', () => {
        if (socket === ws) socket = null;
        settlePending(NOT_CONNECTED_ERROR);
      });
    });
  }

  async function ensureRelay() {
    if (socket !== null && socket.readyState === 1) return socket;
    if (opening !== null) return opening;
    opening = openRelay();
    try {
      return await opening;
    } finally {
      opening = null;
    }
  }

  async function request(op, args, timeoutMs = REQUEST_TIMEOUT_MS) {
    let ws;
    if (portTaken !== '') return { ok: false, error: portTaken };
    try {
      ws = await ensureRelay();
    } catch {
      return { ok: false, error: NOT_CONNECTED_ERROR };
    }
    const id = String(++seq);
    return new Promise((resolveReply) => {
      const timer = globalThis.setTimeout(() => {
        pending.delete(id);
        resolveReply({ ok: false, error: NOT_CONNECTED_ERROR });
      }, timeoutMs);
      pending.set(id, (frame) => {
        globalThis.clearTimeout(timer);
        resolveReply(frame);
      });
      try {
        ws.send(JSON.stringify({ id, op, args }));
      } catch {
        globalThis.clearTimeout(timer);
        pending.delete(id);
        resolveReply({ ok: false, error: NOT_CONNECTED_ERROR });
      }
    });
  }

  /**
   * 试着占这个端口：'bound' 占住了；'relay' 端口上是认这份口令的连接器，走代问；
   * 'foreign' 被别的程序占着。
   */
  async function bindOrProbe(port, writePairing) {
    try {
      local = await createBridge({ ...options, port, writePairing });
      portTaken = '';
      dropRelay();
      return 'bound';
    } catch (error) {
      if (!isPortBusy(error)) throw error;
    }
    if (relayPort === port && socket !== null && socket.readyState === 1) return 'relay';
    if (await probeConnector(port)) {
      if (relayPort !== port) {
        dropRelay();
        relayPort = port;
      }
      portTaken = '';
      return 'relay';
    }
    return 'foreign';
  }

  /**
   * 占端口：显式给了端口就只用它；没给就用记下的端口（没记过是 18765）。
   * 被别的程序占着就往后找空端口占住并记下来，扩展照新写的配对文件、别的连接器照记录找过来，
   * 每台电脑不用手动设端口（用户 2026-12-09：希望每个用户都能正常使用）。
   */
  async function takeLocal() {
    if (local !== null) return local;
    const recorded = recordedPort();
    const fixed = options.portFixed === true;
    const home = recorded ?? DEFAULT_PORT;
    const start = fixed ? options.port : (recorded ?? options.port);
    const first = await bindOrProbe(start, start === home);
    if (first === 'bound') return local;
    if (first === 'relay') return null;
    if (fixed) {
      portTaken =
        '端口 ' +
        start +
        ' 被别的程序占着（不是 Gemini 连接器），连接器起不来：关掉占端口的程序，或换个 --port / PORT';
      return null;
    }
    const last = Math.min(start + PORT_FALLBACK_SPAN, 65535);
    for (let port = start + 1; port <= last; port += 1) {
      const next = await bindOrProbe(port, true);
      if (next === 'bound') {
        recordPort(port);
        return local;
      }
      if (next === 'relay') return null;
    }
    portTaken =
      '端口 ' +
      start +
      ' 到 ' +
      last +
      ' 都被别的程序占着，Gemini 连接器起不来：关掉一些占端口的程序再试';
    return null;
  }

  async function ask(prompt, deepResearch = false, site = DEFAULT_SITE) {
    if (disposed) return { status: 'failed', error: CLOSED_ERROR };
    const bridge = await takeLocal();
    if (bridge !== null) return bridge.ask(prompt, deepResearch, site);
    return toResult(await request('ask', { prompt, deepResearch, site }));
  }

  async function result(id) {
    if (disposed) return { status: 'failed', error: CLOSED_ERROR };
    const bridge = await takeLocal();
    if (bridge !== null) return bridge.result(id);
    return toResult(await request('result', { id: String(id) }));
  }

  async function wait(id, maxMinutes) {
    if (disposed) return { status: 'failed', error: CLOSED_ERROR };
    const maxWaitMs = Math.round(clampWaitMinutes(maxMinutes) * 60 * 1000);
    const bridge = await takeLocal();
    if (bridge !== null) return bridge.wait(id, maxWaitMs);
    const reply = await request('wait', { id: String(id), maxWaitMs }, maxWaitMs + WAIT_SLACK_MS);
    return toResult(reply);
  }

  /**
   * 深度研究审方案：action 是 start（点「开始研究」等最终报告）或 revise（带 feedback 改方案）。
   * 占端口的就走本机 bridge，被占就发 op: 'plan' 让对端代办。
   */
  async function planAction(id, action, feedback) {
    if (disposed) return { status: 'failed', error: CLOSED_ERROR };
    const bridge = await takeLocal();
    if (bridge !== null) return bridge.planAction(id, action, feedback);
    const note = typeof feedback === 'string' ? feedback : '';
    return toResult(await request('plan', { id: String(id), action, feedback: note }));
  }

  async function status() {
    if (disposed) return { connected: false, problem: CLOSED_ERROR, version: '' };
    const bridge = await takeLocal();
    if (bridge !== null) return bridge.status();
    return toStatus(await request('status', undefined));
  }

  function isConnected() {
    if (local !== null) return local.isConnected();
    return socket !== null && socket.readyState === 1;
  }

  async function close() {
    if (disposed) return;
    disposed = true;
    dropRelay();
    settlePending(CLOSED_ERROR);
    const bridge = local;
    local = null;
    if (bridge !== null) await bridge.close();
  }

  return {
    ask,
    result,
    wait,
    planAction,
    status,
    isConnected,
    close,
    port: options.port,
    usingRelay: () => local === null,
  };
}

function asRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? value : {};
}

function textResult(value, isError = false) {
  const text = typeof value === 'string' ? value : JSON.stringify(value);
  return { content: [{ type: 'text', text }], ...(isError ? { isError: true } : {}) };
}

/**
 * 工具层：工具名和参数沿用 mcp.mjs 的 TOOLS，接线是异步版——代问要过一次网络。
 */
export async function startGatewayStdio(gateway) {
  const server = new Server(
    { name: 'gemini-connector', version: '1.0.0' },
    { capabilities: { tools: {} } },
  );
  server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: TOOLS }));
  server.setRequestHandler(CallToolRequestSchema, async (request) => {
    const name = request.params.name;
    const args = asRecord(request.params.arguments);
    if (name === 'gemini_ask') {
      const prompt = args['prompt'];
      if (typeof prompt !== 'string' || prompt === '') return textResult('prompt 不能为空', true);
      const site = typeof args['site'] === 'string' ? args['site'] : undefined;
      return textResult(await gateway.ask(prompt, args['deepResearch'] === true, site));
    }
    if (name === 'gemini_result') {
      const id = args['id'];
      if (typeof id !== 'string' || id === '') return textResult('id 不能为空', true);
      return textResult(await gateway.result(id));
    }
    if (name === 'gemini_wait') {
      const id = args['id'];
      if (typeof id !== 'string' || id === '') return textResult('id 不能为空', true);
      return textResult(await gateway.wait(id, args['maxMinutes']));
    }
    if (name === 'gemini_plan_action') {
      const id = args['id'];
      if (typeof id !== 'string' || id === '') return textResult('id 不能为空', true);
      const action = args['action'];
      if (action !== 'start' && action !== 'revise') {
        return textResult('action 只能是 start 或 revise', true);
      }
      return textResult(await gateway.planAction(id, action, args['feedback']));
    }
    return textResult('不认识的工具：' + String(name), true);
  });
  await server.connect(new StdioServerTransport());
  return server;
}
