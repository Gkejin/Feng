/**
 * 「画布」MCP 服务的进程入口：派活插件给成员会话挂上，用 stdio 一行一条 JSON-RPC。
 * 经基座的事件口（FENG_BASE_PORT、FENG_BASE_TOKEN，派活插件起会话时补进环境）把命令交给画布插件，
 * 按请求号等 canvas/state 回执。用运行时自带的 WebSocket，不另加依赖。
 */
import { resolve } from 'node:path';
import process from 'node:process';
import { clearTimeout, setTimeout } from 'node:timers';
import { fileURLToPath } from 'node:url';
import { createCanvasMcp } from './core.mjs';

const TOKEN_HEADER = 'x-assistant-token';
const STATE_EVENT = 'canvas/state';
/** 改画布要排在用户手上的保存后面，给足时间；读一张很快。 */
const TIMEOUT_MS = 30_000;

function isRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** 连一次基座，后面的命令都走这条；断了下一条命令重连。WebSocket 可注入，单测用假的。 */
export function createBaseSender({ port, token, WebSocketImpl = globalThis.WebSocket }) {
  let socket = null;
  let ready = null;
  let sequence = 0;
  const pending = new Map();

  function connect() {
    if (ready !== null) return ready;
    if (port === '' || token === '') {
      return Promise.reject(new Error('没拿到风的地址，重开这次对话再试'));
    }
    if (typeof WebSocketImpl !== 'function') {
      return Promise.reject(new Error('这个运行环境不支持连风，升级风后再试'));
    }
    ready = new Promise((resolveReady, rejectReady) => {
      const next = new WebSocketImpl(`ws://127.0.0.1:${port}/events`, {
        headers: { [TOKEN_HEADER]: token },
      });
      next.addEventListener('open', () => {
        socket = next;
        resolveReady(next);
      });
      next.addEventListener('error', () => rejectReady(new Error('风没开着或连不上')));
      next.addEventListener('close', () => {
        socket = null;
        ready = null;
        for (const [id, waiter] of pending) {
          clearTimeout(waiter.timer);
          waiter.reject(new Error('和风的连接断了'));
          pending.delete(id);
        }
      });
      next.addEventListener('message', (event) => {
        let message;
        try {
          message = JSON.parse(String(event.data));
        } catch {
          return;
        }
        if (!isRecord(message) || message['type'] !== STATE_EVENT) return;
        const state = isRecord(message['state']) ? message['state'] : {};
        const waiter = pending.get(String(state['requestId'] ?? ''));
        if (waiter === undefined) return;
        clearTimeout(waiter.timer);
        pending.delete(String(state['requestId']));
        waiter.resolve(state);
      });
    }).catch((error) => {
      ready = null;
      throw error;
    });
    return ready;
  }

  return async function send(op, args) {
    const live = socket ?? (await connect());
    const requestId = `canvas-mcp-${process.pid}-${(sequence += 1)}`;
    return await new Promise((resolveSend, rejectSend) => {
      const timer = setTimeout(() => {
        pending.delete(requestId);
        rejectSend(new Error('风那边半分钟没回，可能已经改了，先读一遍再决定'));
      }, TIMEOUT_MS);
      pending.set(requestId, { resolve: resolveSend, reject: rejectSend, timer });
      live.send(
        JSON.stringify({
          type: 'plugin:event',
          pluginId: 'canvas',
          event: 'canvas/command',
          payload: { ...args, op, requestId },
          requestId,
        }),
      );
    });
  };
}

export function main() {
  const server = createCanvasMcp({
    send: createBaseSender({
      port: process.env['FENG_BASE_PORT'] ?? '',
      token: process.env['FENG_BASE_TOKEN'] ?? '',
    }),
  });
  let buffer = '';
  let work = Promise.resolve();
  async function answer(lines) {
    for (const line of lines) {
      if (line.trim() === '') continue;
      let response;
      try {
        response = await server.handleMessage(JSON.parse(line));
      } catch (error) {
        process.stderr.write(`${String(error)}\n`);
        continue;
      }
      if (response !== null) process.stdout.write(`${JSON.stringify(response)}\n`);
    }
  }
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', (chunk) => {
    buffer += String(chunk);
    const lines = buffer.split('\n');
    buffer = lines.pop() ?? '';
    work = work.then(() => answer(lines));
  });
  process.stdin.once('end', () => {
    void work.finally(() => process.exit(0));
  });
}

const invokedDirectly =
  process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (invokedDirectly) main();
