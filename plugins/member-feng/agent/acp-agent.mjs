/* global process, setTimeout, clearTimeout, URL */
/**
 * 风成员的 ACP 端：驱动按 ACP 跟它说话；每一轮起一次风的命令行（打包版跑构建出的 cli.mjs，开发版跑源码 cli.ts），
 * 话从标准输入交进去，风逐行打出的 JSON 事件翻成 ACP 的会话更新（翻法在 feng-events.mjs）。
 *
 * 风的会话按编号存在风自己的家里（FENG_HOME/sessions）：这里用 --session-id 接上，
 * 有这段就接着做，没有就用这个编号新开，应用重启后同一个群会话照样续得上。
 * 派活交来的 MCP 服务器经环境变量 FENG_MCP_SERVERS 交给风；里面有基座的令牌，不写日志。
 * 用户自己接入的 MCP（记忆文件夹里「MCP」那一格）也并进去：派活经 FENG_USER_MCP_DIR 告诉这里在哪，
 * 打开着、写对了的接在派活给的后面，名字和派活给的重了就不接。
 * 停下这一轮就连子进程一起结束风，风每条消息都已落盘，下一轮接着做。
 */
import { spawn, spawnSync as spawnSyncChild } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import {
  USER_MCP_DIR_ENV,
  USER_MCP_MAX_BYTES,
  checkUserMcpEntries,
  isUserMcpFileName,
  parseUserMcpFile,
  withUserMcpServers,
} from '@feng/contracts';
import { createTurnState, translateFengEvent } from './feng-events.mjs';

/**
 * 找风的命令行入口：打包版跑 build-servers 打出的单文件 cli.mjs。外壳把产物根写进 FENG_BUNDLE_ROOT，
 * 单文件就在 <bundleRoot>/apps/风/cli.mjs；旧版按 FENG_PLUGINS_ROOT 拼出的 cli.mjs 仍在（兼容老的启动方式），
 * 这两份产物都不在（开发版）时退回按本模块自身位置拼的源码 cli.ts，Node 直接跑 .ts。
 * 打包版绝不能只靠最后的 new URL 回落：单文件里按自身位置算出的 build/bundle/apps/风/src/cli.ts
 * 只在主仓的旧残留里有，干净出包目录里没有，出包后核对也会把它判成落空。
 */
export function resolveFengCli(env = process.env) {
  const bundleRoot =
    typeof env['FENG_BUNDLE_ROOT'] === 'string' ? env['FENG_BUNDLE_ROOT'].trim() : '';
  if (bundleRoot !== '') {
    const built = join(bundleRoot, 'apps', '风', 'cli.mjs');
    if (existsSync(built)) return built;
  }
  const root = typeof env['FENG_PLUGINS_ROOT'] === 'string' ? env['FENG_PLUGINS_ROOT'].trim() : '';
  if (root !== '') {
    const built = join(root, '..', 'apps', '风', 'cli.mjs');
    if (existsSync(built)) return built;
  }
  return fileURLToPath(new URL('../../../apps/风/src/cli.ts', import.meta.url));
}

/** 风的命令行入口：打包版是构建后的 cli.mjs，开发版是源码 cli.ts。 */
export const FENG_CLI = resolveFengCli();

/** 风命令行收派活交来的服务器清单用的环境变量，和 apps/风/src/mcp-client.ts 的 MCP_SERVERS_ENV 同名。 */
export const MCP_SERVERS_ENV = 'FENG_MCP_SERVERS';

/** 只读时给风的工具：读文件、看目录；不给改文件、跑命令的。 */
export const READ_ONLY_TOOLS = Object.freeze(['read', 'ls']);

/** 驱动切只读时找 id 是 ask 的那一档；风没有逐步审批，这一档就是只看不改。 */
export const MODES = Object.freeze([
  { id: 'work', name: '能改文件、跑命令' },
  { id: 'ask', name: '只看不改' },
]);

/** 风的会话文件以编号命名，只收文件名里不会出事的字；别的编号换成同一个摘要，重启后还对得上。 */
const SAFE_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/u;
const STDERR_TAIL = 4000;
const STOP_WAIT_MS = 5000;
const killTimers = new WeakMap();
/** Node 自己的提醒（实验特性、弃用）不算风的报错原因。 */
const NODE_NOTICE = /ExperimentalWarning|DeprecationWarning|--trace-warnings|--trace-deprecation/u;

function isRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function text(value) {
  return typeof value === 'string' ? value : '';
}

/**
 * 非 Windows 让风单独成进程组，取消时才能把它起的命令、MCP 一起结束；Windows 照旧，不加选项。
 */
export function agentSpawnOptions(platform, options = {}) {
  return platform === 'win32' ? options : { ...options, detached: true };
}

/**
 * 怎么结束风进程：Windows 照旧 taskkill /T /F；其他平台按进程组发信号。
 * 平台、pid、kill 和 spawnSync 都从外面给，单测不用真起进程就能验出发出去的是什么。
 */
export function terminateProcessTree(platform, pid, options = {}) {
  if (pid === undefined) return { command: 'none' };
  const {
    signal = 'SIGTERM',
    kill = (target, sig) => process.kill(target, sig),
    spawnSync = spawnSyncChild,
  } = options;
  if (platform === 'win32') {
    const result = spawnSync('taskkill', ['/pid', String(pid), '/T', '/F'], {
      stdio: 'ignore',
      windowsHide: true,
    });
    if (result?.error !== undefined) {
      kill(pid, signal);
      return { command: 'taskkill', pid, fallback: signal, error: result.error };
    }
    return { command: 'taskkill', pid };
  }
  const target = -pid;
  try {
    kill(target, signal);
    return { command: 'signal', target, signal };
  } catch (error) {
    return { command: 'signal', target, signal, error };
  }
}

/**
 * 读用户接入的 MCP：文件夹里每份 .json 按文件名排好、逐份校验，名字重了的后一份算写错。
 * 文件夹不在、读不了就当没有；太大的那份算写错，不往下读。
 */
export function readUserMcpDir(dir) {
  if (typeof dir !== 'string' || dir === '') return [];
  let names;
  try {
    names = readdirSync(dir).filter(isUserMcpFileName).sort();
  } catch {
    return [];
  }
  const entries = [];
  for (const name of names) {
    const file = join(dir, name);
    try {
      const info = statSync(file);
      if (!info.isFile()) continue;
      if (info.size > USER_MCP_MAX_BYTES) {
        entries.push({
          file: name,
          enabled: false,
          problem: '文件太大：一份服务器配置几百个字就够',
        });
        continue;
      }
      entries.push(parseUserMcpFile(name, readFileSync(file, 'utf8')));
    } catch {
      entries.push({ file: name, enabled: false, problem: '读不出来' });
    }
  }
  return checkUserMcpEntries(entries);
}

export function fengSessionIdOf(id) {
  return SAFE_ID.test(id)
    ? id
    : `h-${createHash('sha256').update(id, 'utf8').digest('hex').slice(0, 40)}`;
}

/**
 * 派活交来的角色：任务中心那台 MCP 的环境变量里写着角色、成员和对话编号，
 * 挑出来原样交给风命令行——风按 FENG_TASK_ROLE 拼系统提示词（指挥规矩只给调度角色）。
 */
export function taskRoleEnvOf(mcpServers) {
  const next = {};
  for (const server of Array.isArray(mcpServers) ? mcpServers : []) {
    const env = isRecord(server) && isRecord(server['env']) ? server['env'] : null;
    if (env === null) continue;
    if (text(env['FENG_TASK_ROLE']) === '') continue;
    for (const key of ['FENG_TASK_ROLE', 'FENG_MEMBER_ID', 'FENG_CONVERSATION_ID']) {
      const value = text(env[key]);
      if (value !== '') next[key] = value;
    }
    break;
  }
  return next;
}

/** 这一轮交给风的话：文字块照拼；带进来的文件内容（embeddedContext）连同出处附在后面。 */
export function promptText(blocks) {
  const parts = [];
  for (const block of Array.isArray(blocks) ? blocks : []) {
    if (!isRecord(block)) continue;
    if (block['type'] === 'text' && text(block['text']) !== '') parts.push(text(block['text']));
    if (block['type'] === 'resource' && isRecord(block['resource'])) {
      const body = text(block['resource']['text']);
      if (body !== '') parts.push(`[${text(block['resource']['uri'])}]\n${body}`);
    }
  }
  return parts.join('\n\n');
}

export function configOptions(session) {
  const model = text(session.model);
  return [
    {
      id: 'mode',
      name: '权限',
      category: 'mode',
      type: 'select',
      currentValue: session.mode,
      options: MODES.map((mode) => ({ id: mode.id, value: mode.id, name: mode.name })),
    },
    // 模型在风自己的设置里选，这里只报回包里写的那个，给右栏「工作环境」看；不给改。
    ...(model === ''
      ? []
      : [
          {
            id: 'model',
            name: '模型',
            category: 'model',
            type: 'select',
            currentValue: model,
            options: [{ id: model, value: model, name: model }],
          },
        ]),
  ];
}

/** 风起的命令、MCP 服务都挂在它下面：停的时候连子进程一起停。 */
function killTree(proc, signal = 'SIGTERM') {
  if (proc.exitCode !== null || proc.signalCode !== null || proc.pid === undefined) return;
  terminateProcessTree(process.platform, proc.pid, { signal });
  if (process.platform === 'win32' || signal !== 'SIGTERM') return;
  const previous = killTimers.get(proc);
  if (previous !== undefined) clearTimeout(previous);
  const timer = setTimeout(() => {
    killTimers.delete(proc);
    killTree(proc, 'SIGKILL');
  }, STOP_WAIT_MS);
  timer.unref?.();
  killTimers.set(proc, timer);
  proc.once('close', () => {
    const pending = killTimers.get(proc);
    if (pending !== undefined) clearTimeout(pending);
    killTimers.delete(proc);
  });
}

/** 风没说为什么就退了：取报错输出最后几行，Node 自己的提醒不算。 */
function stderrReason(stderr) {
  return stderr
    .split(/\r?\n/u)
    .map((line) => line.trim())
    .filter((line) => line !== '' && !NODE_NOTICE.test(line))
    .slice(-3)
    .join('\n');
}

/**
 * 起一个 ACP 端。io 给 stdin/stdout/env，默认用本进程的；cliPath 只给测试换成假的风。
 * 返回 { done }：驱动关掉输入后收拾完会话再结束。
 */
export async function runFengAcpAgent(io = {}) {
  const input = io.stdin ?? process.stdin;
  const output = io.stdout ?? process.stdout;
  const env = io.env ?? process.env;
  const cliPath = io.cliPath ?? FENG_CLI;
  const sessions = new Map();

  function send(message) {
    output.write(`${JSON.stringify(message)}\n`);
  }
  function update(session, payload) {
    send({
      jsonrpc: '2.0',
      method: 'session/update',
      params: { sessionId: session.id, update: payload },
    });
  }

  function createSession(id, params) {
    const session = {
      id,
      fengId: fengSessionIdOf(id),
      cwd: text(params['cwd']) || process.cwd(),
      mcpServers: Array.isArray(params['mcpServers']) ? params['mcpServers'].filter(isRecord) : [],
      mode: 'work',
      model: '',
      turn: null,
    };
    sessions.set(id, session);
    return session;
  }

  function sessionFor(params) {
    const session = sessions.get(text(params['sessionId']));
    if (session === undefined) throw new Error(`没有这个会话：${text(params['sessionId'])}`);
    return session;
  }

  /**
   * 风的环境：沿用本进程的（模型、风的家、按 Node 跑的开关都在里面），换上这个会话的 MCP 服务器，
   * 再接上用户自己接入的。每一轮现读，用户改了文件夹下一轮就跟上。
   */
  function childEnv(session) {
    const next = { ...env };
    delete next[MCP_SERVERS_ENV];
    // 角色只认派活交来的：先清掉外面带进来的，再按任务中心那台 MCP 的环境变量给。
    for (const key of ['FENG_TASK_ROLE', 'FENG_MEMBER_ID', 'FENG_CONVERSATION_ID']) {
      delete next[key];
    }
    const servers = withUserMcpServers(session.mcpServers, readUserMcpDir(env[USER_MCP_DIR_ENV]));
    if (servers.length > 0) next[MCP_SERVERS_ENV] = JSON.stringify(servers);
    Object.assign(next, taskRoleEnvOf(session.mcpServers));
    return next;
  }

  function finish(session, settle) {
    const turn = session.turn;
    if (turn === null) return;
    session.turn = null;
    clearTimeout(turn.cancelTimer);
    settle(turn);
  }

  function prompt(session, params) {
    if (session.turn !== null) throw new Error('上一轮还没结束');
    const task = promptText(params['prompt']);
    if (task.trim() === '') throw new Error('这一轮没有要风做的话');
    const args = [
      cliPath,
      '--session-id',
      session.fengId,
      '--cwd',
      session.cwd,
      ...(session.mode === 'ask' ? ['--tools', READ_ONLY_TOOLS.join(',')] : []),
      '-',
    ];
    return new Promise((resolveTurn, rejectTurn) => {
      const options = agentSpawnOptions(process.platform, {
        cwd: session.cwd,
        env: childEnv(session),
        stdio: ['pipe', 'pipe', 'pipe'],
        windowsHide: true,
      });
      const proc = spawn(process.execPath, args, { ...options, windowsHide: true });
      const turn = {
        proc,
        state: createTurnState(),
        stderr: '',
        spawnError: undefined,
        cancelled: false,
        cancelTimer: undefined,
        resolve: resolveTurn,
        reject: rejectTurn,
      };
      session.turn = turn;
      proc.on('error', (error) => {
        turn.spawnError = error;
        // 根本没起来就不会有 close：当场结掉这一轮。
        if (proc.pid === undefined && session.turn === turn) {
          finish(session, (settled) => settled.reject(new Error(`风起不来：${error.message}`)));
        }
      });
      proc.stdin.on('error', () => undefined);
      proc.stderr.setEncoding('utf8');
      proc.stderr.on('data', (chunk) => {
        turn.stderr = `${turn.stderr}${String(chunk)}`.slice(-STDERR_TAIL);
      });
      createInterface({ input: proc.stdout }).on('line', (line) => {
        if (line.trim() === '' || session.turn !== turn) return;
        let event;
        try {
          event = JSON.parse(line);
        } catch {
          return;
        }
        for (const item of translateFengEvent(event, turn.state).updates) {
          if (item['sessionUpdate'] === 'config_option_update') {
            // 回包里换了模型：记到会话上，整份配置照 ACP 的 config_option_update 报给驱动。
            if (item['model'] === session.model) continue;
            session.model = item['model'];
            update(session, {
              sessionUpdate: 'config_option_update',
              configOptions: configOptions(session),
            });
            continue;
          }
          update(session, item);
        }
      });
      proc.on('close', (code) => {
        if (session.turn !== turn) return;
        finish(session, (settled) => {
          if (settled.cancelled) {
            settled.resolve({ stopReason: 'cancelled' });
          } else if (code === 0) {
            settled.resolve({ stopReason: 'end_turn' });
          } else if (settled.spawnError !== undefined) {
            settled.reject(new Error(`风起不来：${settled.spawnError.message}`));
          } else {
            settled.reject(
              new Error(
                settled.state.error ||
                  stderrReason(settled.stderr) ||
                  `风意外退出（退出码 ${String(code)}）`,
              ),
            );
          }
        });
      });
      proc.stdin.end(task);
    });
  }

  function cancel(session) {
    const turn = session.turn;
    if (turn === null) return;
    turn.cancelled = true;
    killTree(turn.proc);
    // 进程迟迟不退也不让驱动干等：几秒后照停下结算。
    turn.cancelTimer = setTimeout(
      () => finish(session, (settled) => settled.resolve({ stopReason: 'cancelled' })),
      STOP_WAIT_MS,
    );
  }

  async function closeSession(session) {
    sessions.delete(session.id);
    const turn = session.turn;
    if (turn === null) return;
    cancel(session);
    await new Promise((resolveClose) => {
      if (turn.proc.exitCode !== null || turn.proc.pid === undefined) resolveClose();
      else turn.proc.once('close', resolveClose);
    });
  }

  function setOption(session, params) {
    const configId = text(params['configId']);
    const value = text(params['value']);
    if (configId !== 'mode') throw new Error(`没有这个配置项：${configId}`);
    if (!MODES.some((mode) => mode.id === value)) throw new Error(`没有这个权限档：${value}`);
    session.mode = value;
    return { configOptions: configOptions(session) };
  }

  async function handleRequest(method, params) {
    if (method === 'initialize') {
      return {
        protocolVersion: 1,
        agentCapabilities: {
          loadSession: true,
          promptCapabilities: { image: false, audio: false, embeddedContext: true },
        },
        authMethods: [],
        agentInfo: { name: 'feng', version: '0.0.0' },
      };
    }
    if (method === 'session/new') {
      const session = createSession(randomUUID(), params);
      return { sessionId: session.id, configOptions: configOptions(session) };
    }
    if (method === 'session/load' || method === 'session/resume') {
      const id = text(params['sessionId']);
      if (id === '') throw new Error('接着做要给会话编号');
      const session = sessions.get(id) ?? createSession(id, params);
      return { sessionId: session.id, configOptions: configOptions(session) };
    }
    if (method === 'session/set_config_option') return setOption(sessionFor(params), params);
    if (method === 'session/prompt') return await prompt(sessionFor(params), params);
    throw new Error(`不支持的方法：${method}`);
  }

  function handleNotification(method, params) {
    const session = sessions.get(text(params['sessionId']));
    if (session === undefined) return;
    if (method === 'session/cancel') cancel(session);
    if (method === 'session/close') void closeSession(session);
  }

  const lines = createInterface({ input });
  lines.on('line', (line) => {
    if (line.trim() === '') return;
    let message;
    try {
      message = JSON.parse(line);
    } catch {
      return;
    }
    if (!isRecord(message) || typeof message['method'] !== 'string') return;
    const method = message['method'];
    const params = isRecord(message['params']) ? message['params'] : {};
    if (message['id'] === undefined || message['id'] === null) {
      handleNotification(method, params);
      return;
    }
    const id = message['id'];
    handleRequest(method, params).then(
      (result) => send({ jsonrpc: '2.0', id, result: result ?? {} }),
      (error) =>
        send({
          jsonrpc: '2.0',
          id,
          error: { code: -32603, message: error instanceof Error ? error.message : String(error) },
        }),
    );
  });

  const done = new Promise((resolveDone) => {
    lines.on('close', () => {
      void Promise.all([...sessions.values()].map((session) => closeSession(session))).then(() =>
        resolveDone(),
      );
    });
  });
  return { done };
}

const invokedDirectly =
  process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (invokedDirectly) {
  runFengAcpAgent()
    .then(({ done }) => done)
    .then(() => process.exit(0))
    .catch((error) => {
      process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
      process.exit(1);
    });
}
