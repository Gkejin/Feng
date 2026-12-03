import { WebSocket } from 'ws';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { createBridge } from './bridge.mjs';
import { DEFAULT_SITE, NOT_CONNECTED_ERROR } from './config.mjs';
import { TOOLS } from './mcp.mjs';

/** bridge.mjs 占端口失败时抛的原文。 */
const BUSY_MESSAGE = '已有一个 Gemini 连接器在跑';
const CLIENT_PATH = '/gemini-client';
const CLOSED_ERROR = '连接器已关闭';
const REQUEST_TIMEOUT_MS = 30 * 1000;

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
        'ws://127.0.0.1:' +
        options.port +
        CLIENT_PATH +
        '?token=' +
        encodeURIComponent(options.token);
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

  async function request(op, args) {
    let ws;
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
      }, REQUEST_TIMEOUT_MS);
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

  async function takeLocal() {
    if (local !== null) return local;
    try {
      local = await createBridge(options);
    } catch (error) {
      if (!isPortBusy(error)) throw error;
      return null;
    }
    dropRelay();
    return local;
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
    return textResult('不认识的工具：' + String(name), true);
  });
  await server.connect(new StdioServerTransport());
  return server;
}
