/* global process, setTimeout, clearTimeout */
/** M9 MCP stdio 入口：按官方 stdio 传输逐行收发 JSON-RPC，日志只写 stderr。 */
import { resolve } from 'node:path';
import { createConnection } from 'node:net';
import { hostname, userInfo } from 'node:os';
import { fileURLToPath } from 'node:url';
import { WebSocket } from 'ws';
import { TASK_MCP_PROTOCOL, taskMcpPipeName } from '@feng/contracts';
import { createMcpServer } from './core.mjs';
import { createOfflineBridge } from './offline.mjs';

const BASE_TOKEN_HEADER = 'x-assistant-token';
const COMMAND_TIMEOUT_MS = 30000;

function isRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

async function connectBaseBridge(port, token) {
  const socket = new WebSocket(`ws://127.0.0.1:${port}/events`, {
    headers: { [BASE_TOKEN_HEADER]: token },
  });
  await new Promise((resolveReady, rejectReady) => {
    socket.once('open', resolveReady);
    socket.once('error', rejectReady);
  });
  let sequence = 0;
  const pending = new Map();
  const recentStates = new Map();

  socket.on('message', (data) => {
    let message;
    try {
      message = JSON.parse(data.toString());
    } catch {
      return;
    }
    if (!isRecord(message)) {
      return;
    }
    if (message['type'] === 'plugins:state' && message['requestId'] !== null) {
      const waiter = pending.get(String(message['requestId']));
      if (waiter !== undefined) {
        clearTimeout(waiter.timer);
        pending.delete(String(message['requestId']));
        const error = message['error'];
        if (isRecord(error)) {
          waiter.reject(new Error(String(error['message'] ?? '插件命令失败')));
        } else {
          waiter.resolve({
            plugins: message['plugins'] ?? [],
            states: Object.fromEntries(recentStates),
          });
        }
      }
      return;
    }
    if (typeof message['type'] === 'string' && message['type'].endsWith('/state')) {
      recentStates.set(message['type'], message);
      if (recentStates.size > 20) {
        const oldest = recentStates.keys().next().value;
        if (oldest !== undefined) {
          recentStates.delete(oldest);
        }
      }
    }
  });
  socket.on('error', () => undefined);

  return {
    async sendCommand(command) {
      const requestId = `mcp-${(sequence += 1)}`;
      return await new Promise((resolveCommand, rejectCommand) => {
        const timer = setTimeout(() => {
          pending.delete(requestId);
          rejectCommand(new Error('插件命令超时'));
        }, COMMAND_TIMEOUT_MS);
        pending.set(requestId, { resolve: resolveCommand, reject: rejectCommand, timer });
        socket.send(
          JSON.stringify({
            type: 'plugin:event',
            pluginId: command.pluginId,
            event: command.event,
            payload: command.payload,
            requestId,
          }),
        );
      });
    },
    close() {
      for (const waiter of pending.values()) {
        clearTimeout(waiter.timer);
        waiter.reject(new Error('MCP 连接已关闭'));
      }
      pending.clear();
      socket.close();
    },
  };
}

export async function connectPipeBridge(
  path = process.env['FENG_MCP_PIPE'] || taskMcpPipeName(`${hostname()}\\${userInfo().username}`),
) {
  const socket = createConnection(path);
  await new Promise((resolveReady, rejectReady) => {
    socket.once('connect', resolveReady);
    socket.once('error', rejectReady);
  });
  socket.setEncoding('utf8');
  let sequence = 0;
  let buffer = '';
  const pending = new Map();
  socket.on('data', (chunk) => {
    buffer += String(chunk);
    const lines = buffer.split('\n');
    buffer = lines.pop() ?? '';
    for (const line of lines) {
      if (line.trim() === '') continue;
      let message;
      try {
        message = JSON.parse(line);
      } catch {
        continue;
      }
      if (!isRecord(message) || message['protocol'] !== TASK_MCP_PROTOCOL) continue;
      const waiter = pending.get(String(message['id']));
      if (waiter === undefined) continue;
      pending.delete(String(message['id']));
      if (message['ok'] === true) {
        clearTimeout(waiter.timer);
        waiter.resolve(message['result']);
      } else {
        clearTimeout(waiter.timer);
        waiter.reject(new Error(String(message['error'] ?? '任务中心命令失败')));
      }
    }
  });
  socket.on('error', () => undefined);
  // 风关了管道就断：等着的命令当场报错，不干等 30 秒；外面见报错会丢掉这条管道、下次重连。
  let closed = false;
  socket.on('close', () => {
    closed = true;
    for (const waiter of pending.values()) {
      clearTimeout(waiter.timer);
      waiter.reject(new Error('风关了，管道断了'));
    }
    pending.clear();
  });
  async function send(command) {
    if (closed) throw new Error('风关了，管道断了');
    const requestId = `pipe-${(sequence += 1)}`;
    return await new Promise((resolveCommand, rejectCommand) => {
      const timer = setTimeout(() => {
        pending.delete(requestId);
        rejectCommand(new Error('任务中心管道超时'));
      }, COMMAND_TIMEOUT_MS);
      pending.set(requestId, { resolve: resolveCommand, reject: rejectCommand, timer });
      socket.write(`${JSON.stringify({ protocol: TASK_MCP_PROTOCOL, id: requestId, command })}\n`);
    });
  }
  return {
    sendCommand: (command) => send({ ...command, type: 'plugin:event' }),
    /** 查知识库的命令原样发：外壳自己答，不转给插件。 */
    send,
    close() {
      for (const waiter of pending.values()) {
        clearTimeout(waiter.timer);
        waiter.reject(new Error('MCP 连接已关闭'));
      }
      pending.clear();
      socket.end();
    },
  };
}

async function main() {
  const port = process.env['FENG_BASE_PORT'];
  const token = process.env['FENG_BASE_TOKEN'];
  const viaBase = port !== undefined && port !== '' && token !== undefined && token !== '';
  // 管道用到才连，连不上下次再试：风后开也接得上。风没开时任务中心走离线（只读库、改动记进待写文件），
  // 要 .mcp.json 给 FENG_DATA_DIR；没给就照旧报连不上。
  let pipe = null;
  const connectPipe = () => {
    pipe ??= connectPipeBridge().catch((error) => {
      pipe = null;
      throw error;
    });
    return pipe;
  };
  const dataDir = process.env['FENG_DATA_DIR'];
  const offline =
    typeof dataDir === 'string' && dataDir !== '' ? createOfflineBridge(dataDir) : null;
  const bridge = viaBase
    ? await connectBaseBridge(port, token)
    : {
        async sendCommand(command) {
          let live;
          try {
            live = await connectPipe();
          } catch (error) {
            if (offline !== null) return await offline.sendCommand(command);
            throw new Error(`连不上风：${error instanceof Error ? error.message : String(error)}`, {
              cause: error,
            });
          }
          try {
            return await live.sendCommand(command);
          } catch (error) {
            // 风中途关了：丢掉旧管道，下一条重连
            pipe = null;
            throw error;
          }
        },
      };
  async function knowledge(command) {
    let live;
    try {
      live = await connectPipe();
    } catch (error) {
      throw new Error(
        `连不上风，${command?.type === 'gemini' ? '交不了 Gemini' : '查不了知识库'}：${error instanceof Error ? error.message : String(error)}`,
        { cause: error },
      );
    }
    try {
      return await live.send(command);
    } catch (error) {
      pipe = null;
      throw error;
    }
  }
  // 角色、名字、会话由派活起会话时写进环境变量：任务中心派出去的辅助蜂群只看得到看任务卡、报卡住、报一声还在做。
  const server = createMcpServer({
    sendCommand: bridge.sendCommand,
    role: process.env['FENG_TASK_ROLE'],
    memberId: process.env['FENG_MEMBER_ID'],
    sessionId: process.env['FENG_SESSION_ID'],
    knowledge,
    // 交给 Gemini 也只有外壳答得了（Gemini 窗口在外壳里），和查知识库走同一条本机管道。
    gemini: knowledge,
    // 派活给管家群里的风起会话时写进来：多给它管家的修复工具，确认卡挂在那段群会话里。
    butler: process.env['FENG_BUTLER_TOOLS'] === '1',
    conversationId: process.env['FENG_CONVERSATION_ID'],
    owner: process.env['FENG_TASK_OWNER'],
  });

  let buffer = '';
  process.stdin.setEncoding('utf8');
  // 一条条按顺序答；输入关了也等手上这几条答完再退，免得最后一问没回就走
  let work = Promise.resolve();
  async function answer(lines) {
    for (const line of lines) {
      if (line.trim() === '') {
        continue;
      }
      let response;
      try {
        response = await server.handleMessage(JSON.parse(line));
      } catch (error) {
        process.stderr.write(`${String(error)}\n`);
        continue;
      }
      if (response !== null) {
        process.stdout.write(`${JSON.stringify(response)}\n`);
      }
    }
  }
  process.stdin.on('data', (chunk) => {
    buffer += String(chunk);
    const lines = buffer.split('\n');
    buffer = lines.pop() ?? '';
    work = work.then(() => answer(lines));
  });
  const stop = () => {
    bridge.close?.();
    if (pipe !== null) void pipe.then((link) => link.close()).catch(() => undefined);
  };
  process.stdin.once('end', () => {
    void work.finally(() => {
      stop();
      process.exit(0);
    });
  });
  process.once('SIGTERM', stop);
  process.once('SIGINT', stop);
}

const invokedDirectly =
  process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (invokedDirectly) {
  main().catch((error) => {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  });
}
