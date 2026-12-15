/* global process, setTimeout, clearTimeout, URL */
/** M9 MCP stdio 入口：按官方 stdio 传输逐行收发 JSON-RPC，日志只写 stderr。 */
import { resolve } from 'node:path';
import { createConnection } from 'node:net';
import { hostname, userInfo } from 'node:os';
import { fileURLToPath } from 'node:url';
import { WebSocket } from 'ws';
import * as contracts from '@feng/contracts';

const { TASK_MCP_PROTOCOL, taskMcpPipeName, taskMcpPipeNameForDataRoot, clientTaskMcpPipePath } =
  contracts;
import { createMcpServer, DISPATCH_BACKEND_DOWN } from './core.mjs';
import { createDirectBridge } from './direct.mjs';
import { createKnowledgeDirectBridge } from './knowledge-direct.mjs';
import { createOfflineBridge } from './offline.mjs';

const BASE_TOKEN_HEADER = 'x-assistant-token';
const REPO_ROOT = fileURLToPath(new URL('../../..', import.meta.url));
const COMMAND_TIMEOUT_MS = 30000;
// 查知识库可能翻不少文件：放宽到两分钟，其余照旧 30 秒。
const KNOWLEDGE_TIMEOUT_MS = 2 * 60 * 1000;

function isRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** 按命令算该等多久：两处等回复的地方都用它，别各写一份。 */
export function commandTimeoutMs(command) {
  const type = isRecord(command) ? command['type'] : undefined;
  if (type === 'knowledge') return KNOWLEDGE_TIMEOUT_MS;
  return COMMAND_TIMEOUT_MS;
}

/** 把等了几毫秒写成给人看的话：不满一分钟按秒写，满一分钟才按分钟写（30 秒别报成 1 分钟）。 */
export function formatWaitDuration(ms) {
  if (ms < 60000) return `${Math.max(1, Math.round(ms / 1000))} 秒`;
  return `${Math.round(ms / 60000)} 分钟`;
}

/** 会改任务中心的写动作：这些命令超时后照样可能生效，不能只说「超时」让调用方盲重试。 */
const WRITE_CENTER_ACTIONS = new Set([
  'publish',
  'edit',
  'accept',
  'reject',
  'reassign',
  'cancel',
  'startBySelf',
  'propose',
  'approveProposal',
]);

/** 这条管道命令是不是会写任务中心/派活的命令。 */
export function isWriteCenterCommand(command) {
  const payload = isRecord(command) && isRecord(command['payload']) ? command['payload'] : {};
  return payload['op'] === 'dispatch' || WRITE_CENTER_ACTIONS.has(payload['action']);
}

/** 任务中心的请求号：写命令超时回包要带着它，调用方好按它查回执或原样重试。 */
function centerRequestIdOf(command) {
  const payload = isRecord(command) && isRecord(command['payload']) ? command['payload'] : {};
  const value = payload['requestId'];
  return typeof value === 'string' ? value : '';
}

/** 前一条命令等不到回话、连接被作废时，同一条连接上还在等的命令收到的话：可能已经送到风。 */
export const UNCERTAIN_TEXT =
  '同一条管道上前一条命令等不到风回话，管道作废了；这条可能已经送到风、已经生效，先查一下再决定要不要重发';

/**
 * 管道断了要不要换新连接再发一次：连接是自己断的（风关了）照旧重发；
 * 等不到回话作废的（超时那条、连带被拒的）命令可能已经送到风，只有带请求号（风按它认同一笔）
 * 或只读的查资料库才重发，群消息这类不带请求号的不重发，免得执行两遍。
 */
export function shouldResend(error, command) {
  if (!(error instanceof Error) || error.uncertain !== true) return true;
  if (centerRequestIdOf(command) !== '') return true;
  return isRecord(command) && command['type'] === 'knowledge';
}

/**
 * 超时的话把命令类型和等了多久写进去，别只丢一句「超时」。
 * 写命令命令已经送进基座排着、忙完照样执行：超时回包改说「可能已经生效」并带请求号，
 * 结构化标记让 MCP 那头认得出，回头按请求号查回执、别直接重发一遍。
 */
export function timeoutError(command, timeoutMs) {
  const type = isRecord(command) ? command['type'] : undefined;
  const waited = formatWaitDuration(timeoutMs);
  if (isWriteCenterCommand(command)) {
    const requestId = centerRequestIdOf(command);
    const payload = isRecord(command) && isRecord(command['payload']) ? command['payload'] : {};
    const tail = requestId === '' ? '' : `（请求号 ${requestId}）`;
    // 派活超时按任务号确认：请求号是给「重试认同一笔」用的，回执在派活那边、不在任务中心。
    const message =
      payload['op'] === 'dispatch'
        ? `派活命令已送出、基座还没回话，会话可能已经起来了${tail}；先按任务号确认，要重试就带同一个请求号，别直接重发`
        : `命令已送出、基座还没回话，可能已经生效${tail}；先按请求号查结果，别直接重试`;
    const error = new Error(message);
    error.writeTimeout = true;
    error.requestId = requestId;
    return error;
  }
  // 普通插件命令的 type 是 plugin:event，报给人看没意义，就不带类型了。
  if (type === 'knowledge') {
    return new Error(`任务中心管道超时（${type}，等了 ${waited}）`);
  }
  return new Error(`任务中心管道超时（等了 ${waited}）`);
}

/**
 * 管道查知识库失败后的兜底：风没开时先直查本地笔记，直查也失败才抛原来的错。
 * 没给数据文件夹时也没有直查桥。
 */
export async function knowledgeFallback(command, error, direct) {
  if (direct !== null && isRecord(command) && command['type'] === 'knowledge') {
    try {
      return await direct.sendCommand(command);
    } catch {
      // 没选资料文件夹、路径越界、库读不了：直查也失败，照原来的说法报错。
    }
  }
  throw new Error(
    `连不上风，查不了知识库：${error instanceof Error ? error.message : String(error)}`,
    { cause: error },
  );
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
      // 先删再放：放到最后，超了上限挤掉的是最久没更新的那种（原先挤掉最早进表的，状态种类过 20 就总丢一种）。
      recentStates.delete(message['type']);
      recentStates.set(message['type'], message);
      if (recentStates.size > 100) {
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
      const timeoutMs = commandTimeoutMs(command);
      return await new Promise((resolveCommand, rejectCommand) => {
        const timer = setTimeout(() => {
          pending.delete(requestId);
          // 基座 WebSocket 那条写命令也照管道一样说「可能已经生效」并带请求号。
          if (isWriteCenterCommand(command)) {
            rejectCommand(timeoutError(command, timeoutMs));
          } else {
            rejectCommand(new Error(`插件命令超时（等了 ${formatWaitDuration(timeoutMs)}）`));
          }
        }, timeoutMs);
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

/**
 * 连哪条管道：FENG_MCP_PIPE 最优先，其次照基座地址文件里记的实际管道，
 * 都没有才按数据文件夹算（兼容老版本）。没设 FENG_DATA_DIR 的外部脚本也能连上正在跑的风。
 */
export async function defaultTaskMcpPipePath() {
  const override = process.env['FENG_MCP_PIPE'];
  const identity = `${hostname()}\\${userInfo().username}`;
  const dataRoot = (process.env['FENG_DATA_DIR'] ?? '').trim();
  if (typeof clientTaskMcpPipePath === 'function') {
    return await clientTaskMcpPipePath(override, identity, dataRoot === '' ? undefined : dataRoot);
  }
  if (typeof override === 'string' && override !== '') return override;
  if (dataRoot !== '' && typeof taskMcpPipeNameForDataRoot === 'function') {
    return taskMcpPipeNameForDataRoot(identity, dataRoot);
  }
  return taskMcpPipeName(identity);
}

export async function connectPipeBridge(path, onclose = null, token = '') {
  const pipePath = path === undefined || path === '' ? await defaultTaskMcpPipePath() : path;
  const socket = createConnection(pipePath);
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
  // 风关了管道就断：等着的命令当场报错，不干等超时；外面见报错会丢掉这条管道、下次重连。
  let closed = false;
  socket.on('close', () => {
    closed = true;
    // 管道一断就通知主流程丢掉缓存，下一条命令重连；连接代码仍只有这一份。
    if (typeof onclose === 'function') onclose();
    for (const waiter of pending.values()) {
      clearTimeout(waiter.timer);
      waiter.reject(new Error('风关了，管道断了'));
    }
    pending.clear();
  });
  /**
   * 写出去等不到回话：这条连接多半已经半死（命令没送进风，或风的回包回不来）。
   * 当场作废它、通知外面丢掉缓存，下一条命令重连；不然以后每条命令都在这条死连接上干等超时，
   * 派活回「没确认」、等交回一直等不到（2026-12-14 mcp-21592-1797262989525）。
   */
  function abandon() {
    if (closed) return;
    closed = true;
    if (typeof onclose === 'function') onclose();
    for (const waiter of pending.values()) {
      clearTimeout(waiter.timer);
      waiter.reject(Object.assign(new Error(UNCERTAIN_TEXT), { uncertain: true }));
    }
    pending.clear();
    socket.destroy();
  }
  async function send(command) {
    if (closed) throw new Error('风关了，管道断了');
    const requestId = `pipe-${(sequence += 1)}`;
    const timeoutMs = commandTimeoutMs(command);
    return await new Promise((resolveCommand, rejectCommand) => {
      const timer = setTimeout(() => {
        pending.delete(requestId);
        // 写出去了只是没等到回话：可能已经生效，标上，外面据此决定要不要重发。
        rejectCommand(Object.assign(timeoutError(command, timeoutMs), { uncertain: true }));
        abandon();
      }, timeoutMs);
      pending.set(requestId, { resolve: resolveCommand, reject: rejectCommand, timer });
      socket.write(
        `${JSON.stringify({ protocol: TASK_MCP_PROTOCOL, token, id: requestId, command })}\n`,
      );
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
  // 管道用到才连，连不上下次再试：风后开也接得上。风没开时任务中心先直写任务库（direct 桥），
  // 直写不成（库被占、读不出来、改不了）才退回记进待写文件，风下次打开补写；要 .mcp.json 给 FENG_DATA_DIR，
  // 没给就照旧报连不上。
  const dataDir = process.env['FENG_DATA_DIR'];
  let pipe = null;
  const connectPipe = () => {
    if (pipe === null) {
      let link;
      const dropped = () => {
        // 风关了管道：只丢掉这一条缓存，下一条命令自己重连。
        if (pipe === link) pipe = null;
      };
      const connecting = (async () => {
        const dir = (dataDir ?? '').trim();
        if (dir === '') {
          // 没给数据文件夹就读不到令牌：照旧连本机管道（老外壳那份不验令牌）。
          return await connectPipeBridge(undefined, dropped);
        }
        // 构建产物落后于源码时没有这个助手：照旧连本机管道，由调用方决定退回直写。
        if (typeof contracts.ensureBasePipeAddress !== 'function') {
          return await connectPipeBridge(undefined, dropped);
        }
        let access = null;
        let baseError;
        try {
          access = await contracts.ensureBasePipeAddress({
            dataRoot: dir,
            repoRoot: REPO_ROOT,
            env: process.env,
            timeoutMs: 15_000,
            // 任务中心 MCP 一律不自己拉起开发版后台：连不上就走下面的直写兜底。
            // 给一个「当场就退出」的空进程，ensureBasePipeAddress 立刻放弃，不会去 spawn 常驻后台。
            launch: () => ({ exitCode: 1, kill() {} }),
          });
        } catch (error) {
          baseError = error;
        }
        if (access !== null) {
          return await connectPipeBridge(undefined, dropped, access.address.token);
        }
        if (baseError === undefined) baseError = new Error('基座连不上，也没能自己拉起来');
        // 地址文件过期（pid 已死）时，已装版后台开的管道还在，只是不认旧令牌：
        // 按同一条路径再连一次空令牌，先发一条只读 task-board/state 探通；探不通才照原来的错退回直写。
        let bare = null;
        try {
          bare = await connectPipeBridge(undefined, dropped, '');
          await bare.sendCommand({
            pluginId: 'task-board',
            event: 'task-board/command',
            payload: { op: 'state' },
          });
          return bare;
        } catch {
          bare?.close();
          throw baseError;
        }
      })().catch((error) => {
        if (pipe === link) pipe = null;
        throw error;
      });
      link = connecting;
      pipe = connecting;
    }
    return pipe;
  };
  const pipeBroken = (error) =>
    pipe === null || (error instanceof Error && error.message === '风关了，管道断了');
  /** 连一次发一次；管道断了或连不上就重连一次再发，再失败才由 failed 按原说法报错。 */
  async function withPipe(execute, failed, command) {
    let lastError;
    for (let attempt = 0; attempt < 2; attempt += 1) {
      let live;
      try {
        live = await connectPipe();
      } catch (error) {
        lastError = error;
        continue;
      }
      try {
        return await execute(live);
      } catch (error) {
        lastError = error;
        // 命令被拒（ok:false）照旧报错，只有管道断了才重连重发；等不到回话作废的，
        // 可能已经生效的命令只重发带请求号的和只读的（shouldResend），别的照实报「可能已生效」。
        if (attempt === 0 && pipeBroken(error) && shouldResend(error, command)) continue;
        throw error;
      }
    }
    return await failed(lastError);
  }
  const canOffline = typeof dataDir === 'string' && dataDir !== '';
  // 直写桥在前、offline 桥在后：风没开也能把改动写进任务库，写不成才记待写。
  const direct = canOffline ? createDirectBridge({ dataDir }) : null;
  const offline = canOffline ? createOfflineBridge(dataDir) : null;
  // 资料库直查桥：风没开时管道失败先查本地笔记，查不成才照原说法报连不上。
  const knowledgeDirect = canOffline ? createKnowledgeDirectBridge({ dataDir }) : null;
  /** 连不上风时的兜底：先试直写任务库，成功就和在线一样回包、不写待写文件；直写也抛错才走原来的记待写。 */
  async function fallback(command, error) {
    if (direct !== null) {
      try {
        return await direct.sendCommand(command);
      } catch {
        // 直写失败（库被占、读不出来、改不了）：退回原来的 offline 记待写。
      }
    }
    if (offline !== null) return await offline.sendCommand(command);
    throw new Error(`连不上风：${error instanceof Error ? error.message : String(error)}`, {
      cause: error,
    });
  }
  // FENG_BASE_PORT 连不上也接同样的兜底：直写任务库、直写不成记待写，不再一上来就整个退出。
  let baseBridge = null;
  let baseError = null;
  if (viaBase) {
    try {
      baseBridge = await connectBaseBridge(port, token);
    } catch (error) {
      baseError = error;
    }
  }
  const bridge = viaBase
    ? {
        async sendCommand(command) {
          if (baseBridge !== null) {
            try {
              return await baseBridge.sendCommand(command);
            } catch (error) {
              baseError = error;
            }
          }
          return await fallback(command, baseError ?? new Error('连不上风'));
        },
        ...(baseBridge !== null ? { close: () => baseBridge.close() } : {}),
      }
    : {
        async sendCommand(command) {
          return await withPipe(
            (live) => live.sendCommand(command),
            async (error) => fallback(command, error),
            command,
          );
        },
      };
  // 派活不走直写/待写：连不上后台就回哨兵，让 core 明确报错，别让任务进库却没人起会话。
  async function dispatchSendCommand(command) {
    if (viaBase) {
      if (baseBridge !== null) {
        try {
          return await baseBridge.sendCommand(command);
        } catch (error) {
          baseError = error;
        }
      }
      return DISPATCH_BACKEND_DOWN;
    }
    return await withPipe(
      (live) => live.sendCommand(command),
      async () => DISPATCH_BACKEND_DOWN,
      command,
    );
  }
  async function knowledge(command) {
    return await withPipe(
      (live) => live.send(command),
      async (error) => await knowledgeFallback(command, error, knowledgeDirect),
      command,
    );
  }
  // 角色、名字、会话由派活起会话时写进环境变量：任务中心派出去的辅助蜂群只看得到看任务卡、报卡住、报一声还在做。
  const server = createMcpServer({
    sendCommand: bridge.sendCommand,
    sendDispatch: dispatchSendCommand,
    role: process.env['FENG_TASK_ROLE'],
    memberId: process.env['FENG_MEMBER_ID'],
    sessionId: process.env['FENG_SESSION_ID'],
    knowledge,
    // 派活给管家群里的风起会话时写进来：多给它管家的修复工具，确认卡挂在那段群会话里。
    butler: process.env['FENG_BUTLER_TOOLS'] === '1',
    conversationId: process.env['FENG_CONVERSATION_ID'],
    owner: process.env['FENG_TASK_OWNER'],
    // task_wait 等的时候回进度：直接写一行通知，不排在答话队列后面。
    notify: (message) => {
      process.stdout.write(`${JSON.stringify(message)}\n`);
    },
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
