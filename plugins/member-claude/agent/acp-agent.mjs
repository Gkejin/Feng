/* global process, setTimeout, clearTimeout */
/**
 * Claude 成员的 ACP 端：风的驱动按 ACP 跟它说话，它拉起用户自己装的、原样不改的官方 claude 程序，
 * 用 claude 的无界面模式（-p，一行一个 JSON）收发；用户在官方程序里登自己的账号，风不碰登录。
 *
 * 为什么不用别人的转接程序：那些转接程序底下是 Agent SDK，官方规定用 Agent SDK 做的产品要用 API 密钥，
 * 不能配订阅登录；用户拿自己的订阅登原样不改的 Claude Code，官方写明不禁止。
 * 出处：https://code.claude.com/docs/en/legal-and-compliance （2026-11-30 核过）
 *
 * 一个会话一个 claude 进程，进程活着时连着几轮都用它（缓存还热）；换模型、换思考强度、进出只出方案模式时，
 * 下一轮前重开，用 --resume 接上同一段对话。停下这一轮就结束 claude 进程，下一轮再接上。
 */
import { spawn, spawnSync as spawnSyncChild } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import crossSpawn from 'cross-spawn';
import { startPermissionServer } from './permission-server.mjs';
import {
  DEFAULT_MODE,
  EFFORT_CHOICES,
  MODES,
  PERMISSION_TIMEOUT_MS,
  autoAllowEdit,
  buildCliArgs,
  buildMcpConfig,
  configOptions,
  createTurnState,
  toolKind,
  toolLocations,
  toolTitle,
  translateEvent,
  userMessageLine,
} from './stream-json.mjs';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;
const STDERR_TAIL = 4000;
const STOP_WAIT_MS = 5000;
const killTimers = new WeakMap();

function isRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function text(value) {
  return typeof value === 'string' ? value : '';
}

/**
 * 非 Windows 让成员单独成进程组，取消时才能把它起的命令、MCP 一起结束；Windows 照旧，不加选项。
 */
export function agentSpawnOptions(platform, options = {}) {
  return platform === 'win32' ? options : { ...options, detached: true };
}

/**
 * 怎么结束成员进程：Windows 照旧 taskkill /T /F；其他平台按进程组发信号。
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

/** 找到的 claude：.exe 直接起，.cmd 经命令行起（cross-spawn 管转义），.js 用当前 Node 跑。 */
function spawnClaude(executable, args, cwd, env) {
  const options = agentSpawnOptions(process.platform, {
    cwd,
    env,
    stdio: ['pipe', 'pipe', 'pipe'],
    windowsHide: true,
  });
  if (/\.(?:c|m)?js$/iu.test(executable)) {
    return spawn(process.execPath, [executable, ...args], { ...options, windowsHide: true });
  }
  return crossSpawn(executable, args, options);
}

/** claude 起的命令、MCP 服务都挂在它下面：停的时候连子进程一起停。 */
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

/**
 * claude 的环境：关掉它自己的自动记忆；从别的 Claude 会话里起时不让它当成套娃。
 * 审批工具的时限写在 MCP 配置里，老版本 claude 不认那一项，再用环境变量兜一次。
 */
function childEnv(base) {
  const env = {
    ...base,
    CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1',
    MCP_TOOL_TIMEOUT: String(PERMISSION_TIMEOUT_MS),
  };
  delete env['CLAUDECODE'];
  delete env['CLAUDE_CODE_ENTRYPOINT'];
  delete env['FENG_CLAUDE_EXECUTABLE'];
  return env;
}

/** 起不来或半路退出时给人的话。 */
function exitReason(child, code) {
  if (child.spawnError?.code === 'ENOENT') {
    return '找不到官方 claude 程序：先装好 Claude Code，并在里面登录你自己的账号';
  }
  if (child.spawnError !== undefined) {
    return `官方 claude 程序起不来：${child.spawnError.message}`;
  }
  const tail = child.stderr.trim().split(/\r?\n/u).slice(-3).join('\n');
  return tail === '' ? `官方 claude 程序意外退出（退出码 ${String(code)}）` : tail;
}

/**
 * 起一个 ACP 端。io 给 stdin/stdout/env，默认用本进程的；测试里换成管道。
 * 返回 { done }：驱动关掉输入后收拾完会话再结束。
 */
export async function runClaudeAcpAgent(io = {}) {
  const input = io.stdin ?? process.stdin;
  const output = io.stdout ?? process.stdout;
  const env = io.env ?? process.env;
  const executable = text(env['FENG_CLAUDE_EXECUTABLE']) || 'claude';
  const sessions = new Map();
  const waiting = new Map();
  let nextRequestId = 1;
  let permissionSeq = 0;

  function send(message) {
    output.write(`${JSON.stringify(message)}\n`);
  }
  function notify(method, params) {
    send({ jsonrpc: '2.0', method, params });
  }
  /** 驱动只答数字编号的请求。 */
  function request(method, params) {
    const id = nextRequestId++;
    send({ jsonrpc: '2.0', id, method, params });
    return new Promise((resolve, reject) => waiting.set(id, { resolve, reject }));
  }
  function update(session, payload) {
    notify('session/update', { sessionId: session.id, update: payload });
  }

  async function ask(sessionId, step) {
    const session = sessions.get(sessionId);
    if (session === undefined) {
      return { behavior: 'deny', message: '这个会话已经关了' };
    }
    if (step.toolName === 'AskUserQuestion') return await askQuestions(sessionId, step);
    if (autoAllowEdit(session.mode, step.toolName, step.input, session.cwd)) {
      return { behavior: 'allow', updatedInput: step.input };
    }
    permissionSeq += 1;
    const answer = await request('session/request_permission', {
      sessionId,
      toolCall: {
        toolCallId: step.toolUseId || `permission-${permissionSeq}`,
        title: toolTitle(step.toolName, step.input),
        kind: toolKind(step.toolName),
        status: 'pending',
        rawInput: step.input,
        locations: toolLocations(step.input),
      },
      options: [
        { optionId: 'allow', name: '允许这一次', kind: 'allow_once' },
        { optionId: 'reject', name: '不允许', kind: 'reject_once' },
      ],
    });
    const outcome = isRecord(answer) && isRecord(answer['outcome']) ? answer['outcome'] : {};
    if (outcome['outcome'] === 'selected' && outcome['optionId'] === 'allow') {
      // 用户批了交方案：claude 自己退出只出方案模式，这边跟着记成每次都问，下次重开也照这个起。
      if (step.toolName === 'ExitPlanMode') session.mode = DEFAULT_MODE;
      return { behavior: 'allow', updatedInput: step.input };
    }
    return { behavior: 'deny', message: '用户没允许这一步。换个做法，或者停下来问用户。' };
  }

  /**
   * claude 的提问工具（AskUserQuestion）：转成 ACP 的提问，签条上一题一栏、选项一行一个，还能自己写；
   * 你答了，照官方工具参数把答案填进 answers（以问题原文为键）放行，claude 就拿着答案接着做。
   */
  async function askQuestions(sessionId, step) {
    const questions = Array.isArray(step.input['questions'])
      ? step.input['questions'].filter(isRecord)
      : [];
    if (questions.length === 0) return { behavior: 'deny', message: '提问里没有问题' };
    const properties = {};
    questions.forEach((question, index) => {
      const options = Array.isArray(question['options'])
        ? question['options'].filter(isRecord)
        : [];
      const choices = {
        type: 'string',
        enum: options.map((option) => text(option['label'])),
        enumNames: options.map((option) => text(option['label'])),
        'x-feng-descriptions': options.map((option) => text(option['description'])),
      };
      const title =
        questions.length === 1
          ? text(question['header']) || '选一个'
          : text(question['question']) || `第 ${index + 1} 题`;
      properties[`q${index + 1}`] =
        question['multiSelect'] === true
          ? { type: 'array', title, items: choices, 'x-feng-other': true }
          : { ...choices, title, 'x-feng-other': true };
    });
    const answer = await request('elicitation/create', {
      sessionId,
      message:
        questions.length === 1
          ? text(questions[0]['question']) || '成员问你一个问题'
          : `成员问你 ${questions.length} 个问题`,
      requestedSchema: { type: 'object', properties, required: Object.keys(properties) },
    });
    const record = isRecord(answer) ? answer : {};
    if (record['action'] !== 'accept' || !isRecord(record['content'])) {
      return {
        behavior: 'deny',
        message: '用户没有回答这些问题；写了理由的话，会作为下一句话发给你。',
      };
    }
    const content = record['content'];
    const answers = {};
    questions.forEach((question, index) => {
      const value = content[`q${index + 1}`];
      if (value === undefined) return;
      answers[text(question['question'])] = Array.isArray(value)
        ? value.map(String).join(', ')
        : String(value);
    });
    return { behavior: 'allow', updatedInput: { ...step.input, answers } };
  }

  const permissions = await startPermissionServer(ask);

  function finishTurn(session, settle) {
    const turn = session.turn;
    if (turn === null) return;
    session.turn = null;
    clearTimeout(turn.cancelTimer);
    settle(turn);
  }

  function onEvent(session, child, event) {
    if (isRecord(event) && event['type'] === 'system' && event['subtype'] === 'init') {
      child.sawInit = true;
      session.created = true;
    }
    const { updates, usage, done } = translateEvent(event, session.turnState);
    for (const item of updates) update(session, item);
    if (usage !== undefined) {
      if (usage.costUsd !== null) child.cost = usage.costUsd;
      const total = session.costBase + child.cost;
      update(session, {
        sessionUpdate: 'usage_update',
        ...(usage.used !== null && usage.size !== null
          ? { used: usage.used, size: usage.size }
          : {}),
        ...(usage.costUsd !== null ? { cost: { amount: total.toFixed(6), currency: 'USD' } } : {}),
        // claude 报的花费是它按价目表估的；用订阅时并不按这个扣钱。
        estimated: true,
      });
    }
    if (done !== undefined && session.turn !== null && session.turn.child === child) {
      finishTurn(session, (turn) =>
        done.error === undefined
          ? turn.resolve({ stopReason: done.stopReason })
          : turn.reject(new Error(done.error)),
      );
    }
  }

  function onExit(session, child, code) {
    child.exited = true;
    if (session.child === child) session.child = null;
    session.costBase += child.cost;
    child.cost = 0;
    const turn = session.turn;
    if (turn === null || turn.child !== child) return;
    if (turn.cancelled) {
      finishTurn(session, (settled) => settled.resolve({ stopReason: 'cancelled' }));
      return;
    }
    // 接着原来的对话起，却没起来：多半是那段对话在这台电脑上已经没了。开个新的接着做，并说一声。
    if (!child.sawInit && child.resumed && !turn.retried && child.spawnError === undefined) {
      session.created = false;
      const oldClaudeId = session.claudeId;
      session.claudeId = randomUUID();
      turn.retried = true;
      update(session, {
        sessionUpdate: 'agent_message_chunk',
        content: { type: 'text', text: '接不上原来的 Claude 对话，开了一段新的接着做。\n' },
      });
      // 旧会话找不到就是上下文重置，明说并带上会话号与原因，调用方据此决定要不要重派。
      notify('member/attention', {
        sessionId: session.id,
        reason: 'context_reset',
        title: '旧会话找不到，上下文已重置',
        body: `原来的 Claude 会话（${oldClaudeId}）在这台电脑上找不到，已开新会话接着做；旧上下文没有带过来，请决定是否重派。`,
        taskComplete: false,
      });
      const next = startChild(session);
      turn.child = next;
      next.proc.stdin.write(userMessageLine(turn.prompt, session.claudeId));
      return;
    }
    finishTurn(session, (settled) => settled.reject(new Error(exitReason(child, code))));
  }

  function startChild(session) {
    const args = buildCliArgs({
      sessionId: session.claudeId,
      resume: session.created,
      mode: session.mode,
      model: session.model,
      effort: session.effort,
      mcpConfig: buildMcpConfig(session.mcpServers, permissions.urlFor(session.id)),
      disallowedTools: session.disallowedTools,
    });
    const proc = spawnClaude(executable, args, session.cwd, childEnv(env));
    const child = {
      proc,
      resumed: session.created,
      sawInit: false,
      exited: false,
      stderr: '',
      cost: 0,
      spawnError: undefined,
    };
    session.child = child;
    proc.on('error', (error) => {
      child.spawnError = error;
    });
    proc.stdin.on('error', () => undefined);
    proc.stderr.setEncoding('utf8');
    proc.stderr.on('data', (chunk) => {
      child.stderr = `${child.stderr}${String(chunk)}`.slice(-STDERR_TAIL);
    });
    createInterface({ input: proc.stdout }).on('line', (line) => {
      if (line.trim() === '') return;
      let event;
      try {
        event = JSON.parse(line);
      } catch {
        return;
      }
      onEvent(session, child, event);
    });
    proc.on('close', (code) => onExit(session, child, code));
    return child;
  }

  /** 不在一轮里时停 claude：先关输入让它自己收尾，等不到再连子进程一起结束。 */
  function stopChild(child) {
    if (child.exited) return Promise.resolve();
    return new Promise((resolve) => {
      const timer = setTimeout(() => killTree(child.proc), STOP_WAIT_MS);
      child.proc.once('close', () => {
        clearTimeout(timer);
        resolve();
      });
      child.proc.stdin.end();
    });
  }

  function sessionFor(params) {
    const session = sessions.get(text(params['sessionId']));
    if (session === undefined) throw new Error(`没有这个会话：${text(params['sessionId'])}`);
    return session;
  }

  function createSession(id, params, resumed) {
    const meta = isRecord(params['_meta']) ? params['_meta'] : {};
    const claudeMeta = isRecord(meta['claudeCode']) ? meta['claudeCode'] : {};
    const session = {
      id,
      claudeId: UUID.test(id) ? id : randomUUID(),
      created: resumed && UUID.test(id),
      cwd: text(params['cwd']) || process.cwd(),
      mcpServers: Array.isArray(params['mcpServers']) ? params['mcpServers'] : [],
      disallowedTools: Array.isArray(claudeMeta['disallowedTools'])
        ? claudeMeta['disallowedTools'].filter((item) => typeof item === 'string')
        : [],
      mode: DEFAULT_MODE,
      model: '',
      effort: '',
      child: null,
      restart: false,
      turn: null,
      turnState: createTurnState(),
      costBase: 0,
    };
    sessions.set(id, session);
    return session;
  }

  function setOption(session, params) {
    const configId = text(params['configId']);
    const value = text(params['value']);
    if (configId === 'mode') {
      if (!MODES.some((mode) => mode.id === value)) throw new Error(`没有这个模式：${value}`);
      // 只出方案是 claude 自己的模式，进出都要重开；另外两种由风的审批工具当场按新模式放行。
      if ((session.mode === 'plan') !== (value === 'plan')) session.restart = true;
      session.mode = value;
    } else if (configId === 'model') {
      if (value === '') throw new Error('模型不能是空的');
      session.model = value === 'default' ? '' : value;
      session.restart = true;
    } else if (configId === 'effort') {
      if (!EFFORT_CHOICES.some((choice) => choice.value === value)) {
        throw new Error(`没有这个思考强度：${value}`);
      }
      session.effort = value === 'default' ? '' : value;
      session.restart = true;
    } else {
      throw new Error(`没有这个配置项：${configId}`);
    }
    return { configOptions: configOptions(session) };
  }

  async function prompt(session, params) {
    if (session.turn !== null) throw new Error('上一轮还没结束');
    if (session.child !== null && session.restart) await stopChild(session.child);
    session.restart = false;
    const child = session.child ?? startChild(session);
    session.turnState = createTurnState();
    const promptBlocks = Array.isArray(params['prompt']) ? params['prompt'] : [];
    return await new Promise((resolve, reject) => {
      session.turn = {
        resolve,
        reject,
        child,
        prompt: promptBlocks,
        cancelled: false,
        retried: false,
        cancelTimer: undefined,
      };
      child.proc.stdin.write(userMessageLine(promptBlocks, session.claudeId));
    });
  }

  function cancel(session) {
    const turn = session.turn;
    if (turn === null) return;
    turn.cancelled = true;
    killTree(turn.child.proc);
    // 进程迟迟不退也不让驱动干等：几秒后照停下结算。
    turn.cancelTimer = setTimeout(
      () => finishTurn(session, (settled) => settled.resolve({ stopReason: 'cancelled' })),
      STOP_WAIT_MS,
    );
  }

  async function closeSession(session) {
    sessions.delete(session.id);
    if (session.turn !== null) cancel(session);
    if (session.child !== null) {
      const child = session.child;
      killTree(child.proc);
      await new Promise((resolve) => {
        if (child.exited) resolve();
        else child.proc.once('close', resolve);
      });
    }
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
        agentInfo: { name: 'feng-claude', version: '0.0.0' },
      };
    }
    if (method === 'session/new') {
      const session = createSession(randomUUID(), params, false);
      return { sessionId: session.id, configOptions: configOptions(session) };
    }
    if (method === 'session/load' || method === 'session/resume') {
      const id = text(params['sessionId']);
      if (id === '') throw new Error('接着做要给会话编号');
      const session = sessions.get(id) ?? createSession(id, params, true);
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
    if (!isRecord(message)) return;
    const method = message['method'];
    const params = isRecord(message['params']) ? message['params'] : {};
    if (typeof method !== 'string') {
      const waiter = waiting.get(message['id']);
      if (waiter === undefined) return;
      waiting.delete(message['id']);
      if (isRecord(message['error'])) waiter.reject(new Error(text(message['error']['message'])));
      else waiter.resolve(message['result']);
      return;
    }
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

  const done = new Promise((resolve) => {
    lines.on('close', () => {
      void Promise.all([...sessions.values()].map((session) => closeSession(session)))
        .then(() => permissions.close())
        .then(resolve);
    });
  });
  return { done };
}

const invokedDirectly =
  process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (invokedDirectly) {
  runClaudeAcpAgent()
    .then(({ done }) => done)
    .then(() => process.exit(0))
    .catch((error) => {
      process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
      process.exit(1);
    });
}
