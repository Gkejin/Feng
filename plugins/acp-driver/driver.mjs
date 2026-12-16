/* global process, URL, setTimeout, clearTimeout */
/** ACP 驱动核心（M5）：stdio JSON-RPC + 会话生命周期 + 事件投影。只依赖插件宿主下发的 job/stdio 能力。 */
import { createHash, randomBytes } from 'node:crypto';
import { tmpdir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  ACP_DRIVER_PLUGIN_ID,
  GROUPS_SESSION_DELETED_EVENT,
  isPluginCommandForTarget,
  parseGroupsSessionDeletedEvent,
  QUESTION_SKIPPED_REASON,
  questionAnswers,
  questionDeadline,
  questionFieldsFrom,
  SESSION_ENV_EVENT,
} from '@feng/contracts';
import { fitConfigValue } from './config-values.mjs';
import { createTrafficRecorder } from './traffic.mjs';
import {
  scopeCardFields,
  scopeDenyText,
  scopeForRequest,
  scopeFromPayload,
  scopeNeedsAskMode,
  scopeVerdictFor,
} from './scope.mjs';

const ACP_COMMAND_EVENT = 'acp/command';
/** 派活起新会话时带 true：会话号只是派活的编号，不是成员的旧会话，不能走续接。 */
const NEW_SESSION_FLAG = 'createNewSession';

const MEMBER_UPDATE_EVENT = 'member/update';
const MEMBER_ATTENTION_EVENT = 'member/attention';
const USAGE_UPDATED_EVENT = 'usage/updated';
const CONTEXT_COMPACTED_EVENT = 'context/compacted';
const ACP_STATE_EVENT = 'acp/state';
const ACP_PAUSE_EVENT = 'acp/pause';
const ACP_READ_ONLY_EVENT = 'acp/read-only';
const APPROVAL_COMMAND_EVENT = 'approvals/command';
const APPROVAL_DECISION_EVENT = 'approvals/decision';
/** 和契约包的 PLUGIN_LOG_EVENT 同值：插件不许直接用 console，要留痕就经这个事件交给基座写日志。 */
const PLUGIN_LOG_EVENT = 'plugin/log';
const PLUGIN_ID = ACP_DRIVER_PLUGIN_ID;
const DEFAULT_MEMBER_ID = 'fake-member';
/** 只在 driver 内部重放时带上；外部 JSON 载荷无法伪造这个符号。 */
const REPLAY = Symbol('acp-driver-replay');
const REQUEST_TIMEOUT_MS = 10000;
/** 建会话要连上 MCP、准备目录，比普通 ACP 调用慢得多：单独给长时限，可用环境变量调。 */
const DEFAULT_SESSION_NEW_TIMEOUT_MS = 60000;
function sessionNewTimeoutMs() {
  const raw = process.env['ACP_SESSION_NEW_TIMEOUT_MS'];
  const value = typeof raw === 'string' ? Number(raw) : NaN;
  return Number.isFinite(value) && value > 0 ? value : DEFAULT_SESSION_NEW_TIMEOUT_MS;
}
/** 等成员输出时，静默这么久只发一次非破坏性提醒；不取消、不结轮，等显式停止。 */
const IDLE_TIMEOUT_MS = 30 * 60 * 1000;
/** 成员进程的 stderr 只留末尾这么多字：起不来时报错要能看出真实原因（比如 Cannot find module）。 */
const STDERR_TAIL_LIMIT = 400;
/** 进程刚退时 stderr 最后几行和退出码可能还没落定，最多等这么久再报错。 */
const STDERR_SETTLE_MS = 200;
/** 成员偶尔往 stdout 打横幅、提示这类非 JSON 行：同一行在这么久内只记一条日志。 */
const MALFORMED_LINE_LOG_WINDOW_MS = 30 * 1000;

/** 等到 deadline（毫秒时间戳）就放手，用来给「等进程退干净」设上限。 */
function waitUntil(deadline) {
  return new Promise((resolve) => setTimeout(resolve, Math.max(0, deadline - Date.now())));
}

/** ACP 工具类别的中文动词，用在审批卡「为什么」那一行。 */
const TOOL_KIND_VERBS = Object.freeze({
  read: '读取文件',
  edit: '修改文件',
  delete: '删除',
  move: '移动或改名',
  search: '搜索',
  execute: '执行命令',
  think: '思考',
  fetch: '联网读取',
  switch_mode: '切换工作模式',
  other: '使用工具',
});
/** 只读类工具不改任何东西，批准后也谈不上撤回，记成「能撤」。 */
const READ_ONLY_TOOL_KINDS = new Set(['read', 'search', 'think', 'fetch']);

/**
 * 一轮怎么结束（ACP stopReason）→ 给人的提醒。只有正常说完才算 completed，
 * 其余一律按「没做完」提醒，不把半截的结果报成完成。
 */
const STOP_NOTICES = Object.freeze({
  cancelled: ['成员已停下', '这一轮已停止。'],
  max_tokens: ['成员没说完', '回复长度到了上限，这一轮停在半截。'],
  max_turn_requests: ['成员没做完', '这一轮的调用次数到了上限。'],
  refusal: ['成员拒绝了这一轮', '成员没有执行这一轮的要求。'],
  idle_timeout: ['成员 30 分钟没有输出', '成员 30 分钟没有任何输出，这一轮按失败结束。'],
  idle_alert: ['成员长时间没有输出', '成员已静默一段时间，会话仍在运行，如需中止请手动停止。'],
});

export function defaultAgentArgs() {
  return [fileURLToPath(new URL('../../tools/fake-agent/index.mjs', import.meta.url))];
}

/**
 * 没指定工作目录的会话站在哪：成员进程是外部程序，站在「程序」文件夹里会让启动器换版改名被挡，
 * 所以只认数据文件夹，拿不到就用系统临时目录，任何情况下都不回落到 process.cwd()。
 */
export function defaultSessionCwd(dataDir) {
  return typeof dataDir === 'string' && dataDir.trim() !== '' ? dataDir.trim() : tmpdir();
}

/** 会话编号里有不安全字符时换成 h-<sha256 前 40 位>，和 member-feng 存会话记录的文件名同一规则。 */
const SAFE_SESSION_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/u;
/** 没显式给工作目录的会话，各自站在数据文件夹下的这个子目录里。 */
const SESSION_DIR_NAME = '会话';

function sessionDirNameOf(sessionId) {
  return SAFE_SESSION_ID.test(sessionId)
    ? sessionId
    : `h-${createHash('sha256').update(sessionId, 'utf8').digest('hex').slice(0, 40)}`;
}

/**
 * 一个会话自己的文件夹：<数据文件夹>/会话/<会话编号>。
 * 成员的临时产物落在里面，会话彻底删掉时整目录一起删，不用再猜谁在里面留了什么。
 */
function sessionCwdIn(dataDir, sessionId) {
  return join(defaultSessionCwd(dataDir), SESSION_DIR_NAME, sessionDirNameOf(sessionId));
}

function asRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? value : {};
}

/**
 * 派活编号直接进入 ACP 驱动时的前缀：`m9-mcp-…`（任务中心直派）、`center-<任务号>-<成员>-<时间>`（中心调度）。
 * 应用重启后驱动不认识这个编号，按老规矩会走 session/load、session/resume；这里认出它是派活新会话，不续接。
 * 群里成员会话走 ACP 驱动会话号或群会话号，不带这两种前缀，续接照旧。
 */
export function isDispatchNewSessionId(sessionId) {
  return (
    typeof sessionId === 'string' &&
    (sessionId.startsWith('m9-mcp-') || sessionId.startsWith('center-'))
  );
}

/** 命令是否要接着成员的旧会话：显式新会话标志和派活编号都不算续接。 */
function shouldResumeSession(payload) {
  if (payload?.[NEW_SESSION_FLAG] === true) return false;
  const requested =
    typeof payload?.sessionId === 'string' && payload.sessionId !== '' ? payload.sessionId : null;
  if (requested === null) return false;
  return !isDispatchNewSessionId(requested);
}

function configOverridesFrom(value) {
  const result = {};
  for (const [key, item] of Object.entries(asRecord(value))) {
    if (key !== '' && typeof item === 'string' && item !== '') {
      result[key] = item;
    }
  }
  return result;
}

/** 启动配置里的 env 并入基座已有环境；PATH 始终保留基座值。 */
function mergeLaunchEnv(baseEnv, launch) {
  const merged = { ...baseEnv };
  const extra = asRecord(launch?.env);
  for (const [key, value] of Object.entries(extra)) {
    if (key.toLowerCase() === 'path') {
      continue;
    }
    if (value !== undefined && value !== null) {
      merged[key] = String(value);
    }
  }
  return merged;
}

function textOfContent(content) {
  if (typeof content === 'string') {
    return content;
  }
  if (Array.isArray(content)) {
    return content
      .map((block) => {
        const record = asRecord(block);
        return typeof record['text'] === 'string' ? record['text'] : '';
      })
      .join('');
  }
  const record = asRecord(content);
  return typeof record['text'] === 'string' ? record['text'] : JSON.stringify(content ?? '');
}

function view(state) {
  return {
    sessionId: state.sessionId,
    round: state.round,
    conversation: state.conversation.map((turn) => ({ ...turn })),
    ...(Array.isArray(state.mcpServers) ? { mcpServers: mcpServerViews(state.mcpServers) } : {}),
    ...(Array.isArray(state.configOptions)
      ? { configOptions: state.configOptions.map((option) => ({ ...asRecord(option) })) }
      : {}),
  };
}

/** 配置里的 env 值不进 ACP 状态事件，只留键名让人能核对确实传了哪些变量。 */
function mcpServerViews(servers) {
  return servers.map((server) => {
    const record = asRecord(server);
    return {
      name: String(record.name ?? ''),
      command: String(record.command ?? ''),
      args: Array.isArray(record.args) ? record.args.map(String) : [],
      envKeys: Object.keys(asRecord(record.env)).map(String),
    };
  });
}

function mcpServersForRpc(payload) {
  if (!Array.isArray(payload?.mcpServers)) {
    return [];
  }
  return payload.mcpServers
    .map((server) => asRecord(server))
    .filter((server) => server['name'] !== '' && server['command'] !== '')
    .map((server) => ({
      name: String(server['name']),
      command: String(server['command']),
      args: Array.isArray(server['args']) ? server['args'].map(String) : [],
      ...(Object.keys(asRecord(server['env'])).length > 0
        ? { env: { ...asRecord(server['env']) } }
        : {}),
    }));
}

/**
 * 同意成员的问题时回的表单：有默认值的用默认值，是非题填「是」，别的项不填。
 * 要你填字、选项的问题，这里不替你编，答案经「不同意」的理由发给成员。
 */
function acceptContent(schema) {
  const content = {};
  for (const [name, field] of Object.entries(asRecord(asRecord(schema)['properties']))) {
    const record = asRecord(field);
    if (Object.hasOwn(record, 'default')) {
      content[name] = record['default'];
    } else if (record['type'] === 'boolean') {
      content[name] = true;
    }
  }
  return content;
}

/**
 * 盯着成员进程：接住 stderr 末尾一段，记下退出码。
 * 成员起不来（缺模块、缺参数、命令行不对）时只会往 stderr 写一句就退出，
 * 不接住这段，报错只剩「stdout 已关闭」，看不出真实原因。
 */
function watchMemberProcess(job) {
  let tail = '';
  let exitCode = null;
  const stderr = job?.stderr ?? null;
  stderr?.setEncoding?.('utf8');
  stderr?.on?.('data', (chunk) => {
    tail = (tail + String(chunk)).slice(-STDERR_TAIL_LIMIT);
  });
  // 句柄给的是子进程本身时才有 exit 事件；宿主给的句柄只带 pid，取不到就记 null，不编一个数。
  job?.on?.('exit', (code) => {
    exitCode = typeof code === 'number' ? code : null;
  });
  const stderrSettled = new Promise((resolve) => {
    if (stderr === null || typeof stderr.once !== 'function') {
      resolve();
      return;
    }
    stderr.once('close', resolve);
    stderr.once('end', resolve);
  });
  // 句柄是子进程本身时才拿得到退出码；宿主句柄只给 pid，等也等不到，直接记「未知」。
  const knowsExitCode =
    typeof job === 'object' && job !== null && ('exitCode' in job || typeof job.on === 'function');
  const readExitCode = () => (typeof job?.exitCode === 'number' ? job.exitCode : exitCode);
  return {
    /** 报错里那截补充说明：退出码加 stderr 末尾；退出码拿不到就写「未知」，不编一个数。 */
    async reason() {
      const deadline = Date.now() + STDERR_SETTLE_MS;
      // stdout 断了不代表 stderr 已经收全，也不代表退出码已经写进句柄：等到位再报。
      await Promise.race([stderrSettled, waitUntil(deadline)]);
      let code = readExitCode();
      while (code === null && knowsExitCode && Date.now() < deadline) {
        await waitUntil(Date.now() + 10);
        code = readExitCode();
      }
      const text = tail.replace(/\s+/g, ' ').trim();
      const parts = [`退出码 ${code === null ? '未知' : code}`];
      if (text !== '') {
        parts.push(`stderr 末尾：${text}`);
      }
      return parts.join('，');
    },
  };
}

/**
 * onClose：成员的 stdout 断了（进程退出）时先调它，再让还在等答复的调用失败。
 * 先后不能反：调用一失败，这一轮就收尾、把挂着的卡当「撤回」结清，进程退出要记成「已失效」。
 * exitReason：进程退出时报错补的那截（退出码、stderr 末尾），现取现报，等进程真退了才准。
 */
function createRpc(
  stdin,
  stdout,
  onRequest,
  {
    memberId = '',
    recordTraffic = () => undefined,
    onClose = () => undefined,
    exitReason = null,
    onMalformedLine = () => undefined,
    onActivity = () => undefined,
  } = {},
) {
  let nextId = 1;
  let buffer = '';
  let closed = false;
  // 报错一律写清是哪个成员：一个驱动里同时挂着好几个成员，只说「成员」分不出是谁。
  const who = memberId === '' ? '成员' : `成员 ${memberId}`;
  const pending = new Map();

  function send(message) {
    // 会话关掉后还在路上的答复（比如刚结清的权限请求）直接丢掉，不往已关的管道里写。
    if (closed) {
      return;
    }
    if (stdin === null) {
      throw new Error(`${who} 没有可写 stdin`);
    }
    const line = JSON.stringify(message);
    stdin.write(`${line}\n`);
    recordTraffic('发出', line);
  }

  /** 解析一行 stdout：非法行只提醒不拒请求；带 method 的是请求，带 id 的是答复。 */
  function handleLine(line) {
    if (line.trim() === '') {
      return;
    }
    recordTraffic('收到', line);
    // 成员吐出这一行就说明它还活着：让这一轮的静默计时从头再数。
    onActivity();
    let message;
    try {
      message = JSON.parse(line);
    } catch {
      onMalformedLine(line);
      return;
    }
    if (typeof message?.method === 'string') {
      void Promise.resolve(onRequest(message))
        .then((result) => {
          if (typeof message.id === 'number') {
            send({ jsonrpc: '2.0', id: message.id, result: result ?? {} });
          }
        })
        .catch((error) => {
          if (typeof message.id === 'number') {
            send({
              jsonrpc: '2.0',
              id: message.id,
              error: {
                code: -32603,
                message: error instanceof Error ? error.message : String(error),
              },
            });
          }
        });
      return;
    }
    const waiter = pending.get(message?.id);
    if (waiter === undefined) {
      return;
    }
    pending.delete(message.id);
    clearTimeout(waiter.timer);
    if (message.error !== undefined) {
      waiter.reject(new Error(String(message.error?.message ?? 'ACP 调用失败')));
    } else {
      waiter.resolve(message.result ?? {});
    }
  }

  stdout?.setEncoding?.('utf8');
  stdout?.on?.('data', (chunk) => {
    buffer += String(chunk);
    const lines = buffer.split('\n');
    buffer = lines.pop() ?? '';
    for (const line of lines) {
      handleLine(line);
    }
  });
  stdout?.on?.('close', () => {
    // 成员可能没写换行就退了：缓冲里留的最后一行照样当一行解析，别把答复丢了。
    // 要在摘掉 pending 之前做，否则这行就算合法也没人认领。
    if (buffer !== '') {
      const last = buffer;
      buffer = '';
      handleLine(last);
    }
    // 成员不在了：之后的答复（包括下面结清时答的「取消」）都不再往已断的管道里写。
    closed = true;
    onClose();
    // 先摘掉在等的调用再取退出原因：取原因要等 stderr 落定，这期间新来的调用不算这一批。
    const waiting = [...pending.values()];
    pending.clear();
    for (const waiter of waiting) {
      clearTimeout(waiter.timer);
    }
    if (waiting.length === 0) {
      return;
    }
    const rejectAll = (detail) => {
      const suffix = typeof detail === 'string' && detail !== '' ? `（${detail}）` : '';
      for (const waiter of waiting) {
        waiter.reject(new Error(`${who} stdout 已关闭${suffix}`));
      }
    };
    void Promise.resolve()
      .then(() => (typeof exitReason === 'function' ? exitReason() : ''))
      .then(rejectAll, () => rejectAll(''));
  });

  return {
    notify(method, params) {
      send({ jsonrpc: '2.0', method, params });
    },
    /** timeoutMs 传 null 表示不限时：一轮对话可能等人批准，长短由人定，停下靠 session/cancel。 */
    request(method, params, timeoutMs = REQUEST_TIMEOUT_MS) {
      const id = nextId++;
      return new Promise((resolve, reject) => {
        const timer =
          timeoutMs === null
            ? undefined
            : setTimeout(() => {
                pending.delete(id);
                reject(new Error(`ACP 调用超时：${method}`));
              }, timeoutMs);
        pending.set(id, { resolve, reject, timer });
        send({ jsonrpc: '2.0', id, method, params });
      });
    },
    close() {
      closed = true;
      for (const waiter of pending.values()) {
        clearTimeout(waiter.timer);
        waiter.reject(new Error('ACP 会话已关闭'));
      }
      pending.clear();
    },
  };
}

function updateKind(sessionUpdate) {
  switch (sessionUpdate) {
    case 'agent_message_chunk':
    case 'user_message_chunk':
    case 'agent_message':
    case 'user_message':
      return 'message';
    case 'agent_thought_chunk':
      return 'thought';
    case 'tool_call':
    case 'tool_call_update':
      return 'tool_call';
    case 'plan':
      return 'plan';
    case 'usage_update':
      return 'usage';
    case 'quota':
      return 'quota';
    case 'compaction_update':
    case 'compaction_summary_chunk':
      return 'compaction';
    default:
      return 'config';
  }
}

export function createAcpDriver(ctx, resources, options = {}) {
  const sessions = new Map();
  /** 数据文件夹：没显式给工作目录的会话，目录落在它下面的「会话/<会话编号>」里。 */
  const dataDir =
    typeof options.dataDir === 'string' && options.dataDir.trim() !== ''
      ? options.dataDir.trim()
      : null;
  /** 一轮里成员静默多久发一次预警：默认 30 分钟，单测注入小值以便用假时钟验证。 */
  const idleTimeoutMs =
    typeof options.idleTimeoutMs === 'number' &&
    Number.isFinite(options.idleTimeoutMs) &&
    options.idleTimeoutMs > 0
      ? options.idleTimeoutMs
      : IDLE_TIMEOUT_MS;
  /** 问答卡没人答多少秒静默跳过：服务入口按设置「问答卡静默跳过」现读；没给就一直等。 */
  const questionSkipSeconds =
    typeof options.questionSkipSeconds === 'function' ? options.questionSkipSeconds : () => 0;
  /** 问答卡的跳过计时：卸载时一并清掉，热重载不留计时器。 */
  const questionTimers = new Set();
  /** 会话号 → 起会话时用的目录；界面或任务显式给了 cwd 的记成 explicit，删会话时不替用户删。 */
  const sessionDirs = new Map();
  // 所有起进程/发话路径的唯一暂停权威。UI 插件只保留这份状态的投影。
  let readOnly = false;
  /** 只读前的模式按成员记，暂停重开后仍能恢复。 */
  const readOnlyPreviousModes = new Map();
  let readOnlyModeFailures = new Set();
  const pauseState = {
    all: false,
    startedAt: null,
    stoppedRounds: 0,
    blockedPrompts: 0,
    stoppedMembers: new Set(),
    details: [],
    members: new Map(),
    pending: new Map(),
    resuming: new Set(),
    pendingReadOnly: null,
  };
  /** 会话号 → 成员：只带会话号的 prompt 也靠它定成员。 */
  const sessionOwner = new Map();
  /** 正在起的会话：pause 先标叫停，start 在每个 await 后检查。 */
  const starting = new Map();
  /** 因暂停被杀的会话：恢复后允许用原会话号重开。 */
  const pausedSessions = new Map();
  /** 进程自己退出过的会话编号：再按这个编号发话要明确报错，不静默重连丢掉上下文。 */
  const deadSessions = new Set();
  /** 起会话没成的编号：initialize/session/new 失败后不能把这条会话当成起来过再续用。 */
  const failedStarts = new Set();
  /** 已提醒过「模型覆盖没生效」的「成员 + 会话」：同一条会话不重复播报。 */
  const overrideUnsupportedNotified = new Set();
  let active = null;
  let commandDispose = null;
  let decisionDispose = null;
  let sessionDeletedDispose = null;
  let permissionSeq = 0;
  // 卡号带上这次拉起的标记：审批队列存盘、重启后还在，驱动的序号却从头数；同一条成员会话
  // 重启后再问，不带标记就和重启前那张同号，被审批当成旧卡吞掉，成员一直等不到。
  const bootTag = `${Date.now().toString(36)}${randomBytes(3).toString('hex')}`;
  const traffic =
    options.traffic ??
    createTrafficRecorder({
      limit: options.trafficLimit,
      onFrame: options.onTrafficFrame,
    });

  function emit(event, payload) {
    ctx.emit(event, payload);
  }

  function log(level, message) {
    emit(PLUGIN_LOG_EVENT, { type: PLUGIN_LOG_EVENT, pluginId: PLUGIN_ID, level, message });
  }

  /** 群聊发起的会话带群会话编号，事件都捎上它，群服务据此把回复落回原会话。 */
  function conversationOf(session) {
    return typeof session.conversationId === 'string' && session.conversationId !== ''
      ? { conversationId: session.conversationId }
      : {};
  }

  function memberLabel(memberId) {
    if (typeof options.resolveMember !== 'function') {
      return memberId;
    }
    const label = asRecord(options.resolveMember(memberId))['label'];
    return typeof label === 'string' && label !== '' ? label : memberId;
  }

  function stopListening(dispose) {
    if (typeof dispose === 'function') {
      dispose();
    } else {
      dispose?.dispose?.();
    }
  }

  /** 工作目录不合法时先发中文提示，再中断本次启动；cwdNotified 避免 apply 的兜底提示重复播报。 */
  function cwdError(message, payload) {
    const error = new Error(message);
    error.cwdNotified = true;
    emit(MEMBER_ATTENTION_EVENT, {
      type: MEMBER_ATTENTION_EVENT,
      pluginId: PLUGIN_ID,
      memberId:
        typeof payload?.memberId === 'string' && payload.memberId !== ''
          ? payload.memberId
          : DEFAULT_MEMBER_ID,
      sessionId:
        typeof payload?.sessionId === 'string' && payload.sessionId !== ''
          ? payload.sessionId
          : 'idle',
      round: 0,
      reason: 'aborted',
      title: '工作目录无效',
      body: message,
      taskComplete: false,
    });
    return error;
  }

  /** 单测环境（vitest）才允许回落到假成员脚本：正式用不能拿测试用的假成员顶替没接启动命令的成员。 */
  function inUnitTestEnvironment() {
    return process.env['VITEST'] === 'true';
  }

  /** 只登记了元数据、没有启动命令的成员（codex 这类）：直接报错，不再拿假成员顶上。 */
  function noLaunchError(memberId) {
    return new Error(
      `这个成员还没有接入启动命令：成员 ${memberId} 在登记里没有启动命令，起不了会话`,
    );
  }

  /** 单次覆盖没生效：成员照默认配置起会话，但要让用户知道这一轮不是他选的那个模型。 */
  function notifyOverrideUnsupported(memberId, sessionId, resolution) {
    const key = `${memberId}\u0000${sessionId}`;
    if (overrideUnsupportedNotified.has(key)) {
      return;
    }
    overrideUnsupportedNotified.add(key);
    const message =
      typeof resolution['message'] === 'string' && resolution['message'] !== ''
        ? resolution['message']
        : '这个成员不支持单设模型';
    const ignored = Array.isArray(resolution['ignored'])
      ? resolution['ignored'].filter((item) => typeof item === 'string')
      : [];
    const detail = ignored.length > 0 ? `${message}（${ignored.join('、')}）` : message;
    emit(MEMBER_ATTENTION_EVENT, {
      type: MEMBER_ATTENTION_EVENT,
      pluginId: PLUGIN_ID,
      memberId,
      sessionId,
      round: 0,
      reason: 'aborted',
      title: '模型覆盖没生效',
      body: `${detail}，这一轮按成员自己的默认配置起会话。`,
      taskComplete: false,
    });
  }

  function scopedFsFor(cwd) {
    if (typeof ctx?.fs !== 'function') {
      return null;
    }
    try {
      const scoped = ctx.fs({ allow: [cwd] });
      return scoped !== null && typeof scoped === 'object' && typeof scoped.list === 'function'
        ? scoped
        : null;
    } catch {
      return null;
    }
  }

  /** 会话目录靠基座的受限文件接口建和删；拿不到这份能力就只给路径，不假装建过。 */
  function dataFs() {
    if (typeof ctx?.fs !== 'function' || dataDir === null) {
      return null;
    }
    try {
      const scoped = ctx.fs({ allow: [dataDir] });
      return scoped !== null && typeof scoped === 'object' && typeof scoped.mkdir === 'function'
        ? scoped
        : null;
    } catch {
      return null;
    }
  }

  /** 起会话前把会话目录建出来：成员的临时产物才有地方落，删会话时整目录删。 */
  async function ensureSessionDir(dir, payload) {
    const fs = dataFs();
    if (fs === null) {
      return;
    }
    try {
      await fs.mkdir(dir, { recursive: true });
    } catch (error) {
      throw cwdError(`会话目录建不出来：${dir}（${errorReason(error)}）`, payload);
    }
  }

  /** 删会话前先取消并结束这个会话下在跑的成员：进程退干净了才轮得到删文件夹，也不会再有迟到的 update。 */
  async function stopSessionForDeletion(sessionId) {
    const session = sessions.get(sessionId);
    if (session === undefined || session.closed) {
      return;
    }
    // 先走既有的取消路径：给成员发 session/cancel，本轮按取消收尾。
    cancel({ sessionId });
    // 再结束进程、清掉会话登记；await 完这一步进程才真的退了。
    await killSession(session, 'closed');
  }

  /** 会话被彻底删掉时先停成员再删文件夹；不是有效删除事件就不动。 */
  async function forgetDeletedSession(payload) {
    const deleted = parseGroupsSessionDeletedEvent(payload);
    if (deleted === null) {
      return;
    }
    await stopSessionForDeletion(deleted.sessionId);
    await forgetSessionDir(payload);
  }

  /**
   * 会话彻底删掉（不是进「最近删除」）时把这个会话的文件夹整个删掉。
   * 目录本来就不在当没事；界面或任务显式给了 cwd 的，那份目录不是驱动建的，不替用户删。
   */
  async function forgetSessionDir(payload) {
    const deleted = parseGroupsSessionDeletedEvent(payload);
    if (deleted === null) {
      return;
    }
    const known = sessionDirs.get(deleted.sessionId);
    sessionDirs.delete(deleted.sessionId);
    if (known?.explicit === true) {
      return;
    }
    const dir = known?.dir ?? (dataDir === null ? null : sessionCwdIn(dataDir, deleted.sessionId));
    const fs = dataFs();
    if (dir === null || fs === null) {
      return;
    }
    try {
      await fs.remove(dir, { recursive: true, force: true });
    } catch (error) {
      // 成员进程还占着文件、目录被删掉一半：记一笔就完，不挡删会话本身，也不回给界面报错。
      log('warn', `会话目录没删掉：${dir}（${errorReason(error)}）`);
    }
  }

  function errorReason(error) {
    if (error instanceof Error && error.message !== '') {
      return error.message;
    }
    return typeof error === 'string' && error !== '' ? error : '未知错误';
  }

  async function resolveStartCwd(payload, sessionId) {
    const requested = payload?.['cwd'];
    if (requested === undefined || requested === null || requested === '') {
      // 没显式给就按会话分开：每个会话一个文件夹，成员的临时产物落在里面。
      if (dataDir !== null && typeof sessionId === 'string' && sessionId !== '') {
        const dir = sessionCwdIn(dataDir, sessionId);
        await ensureSessionDir(dir, payload);
        sessionDirs.set(sessionId, { dir, explicit: false });
        return { cwd: dir, checked: false, requested: false };
      }
      return { cwd: options.cwd ?? defaultSessionCwd(), checked: false, requested: false };
    }
    if (typeof requested !== 'string' || !isAbsolute(requested)) {
      throw cwdError('工作目录必须是绝对路径', payload);
    }
    const scoped = scopedFsFor(requested);
    if (scoped === null) {
      if (typeof sessionId === 'string' && sessionId !== '') {
        sessionDirs.set(sessionId, { dir: requested, explicit: true });
      }
      return { cwd: requested, checked: false, requested: true };
    }
    try {
      await scoped.list(requested);
    } catch {
      throw cwdError(`工作目录不存在、不可访问或不是文件夹：${requested}`, payload);
    }
    if (typeof sessionId === 'string' && sessionId !== '') {
      sessionDirs.set(sessionId, { dir: requested, explicit: true });
    }
    return { cwd: requested, checked: true, requested: true };
  }

  function emitState(session, status = 'running') {
    emit(ACP_STATE_EVENT, {
      type: ACP_STATE_EVENT,
      pluginId: PLUGIN_ID,
      memberId: session.memberId,
      sessionId: session.sessionId,
      ...conversationOf(session),
      status,
      state: view(session),
    });
  }

  /** 会话环境：工作目录、模型、权限模式；同值不重发，右侧面板据此更新「环境」组。 */
  function configOptionText(session, id) {
    const option = session.configOptions.find((item) => asRecord(item)['id'] === id);
    const record = asRecord(option);
    return firstText(record['value'], record['currentValue'], record['current']);
  }

  function emitSessionEnv(session) {
    const next = {
      cwd: session.cwd,
      model: configOptionText(session, 'model'),
      permissionMode: configOptionText(session, 'mode'),
    };
    const previous = session.sessionEnv;
    if (
      previous !== undefined &&
      previous.cwd === next.cwd &&
      previous.model === next.model &&
      previous.permissionMode === next.permissionMode
    ) {
      return;
    }
    session.sessionEnv = next;
    emit(SESSION_ENV_EVENT, {
      type: SESSION_ENV_EVENT,
      pluginId: PLUGIN_ID,
      memberId: session.memberId,
      sessionId: session.sessionId,
      ...conversationOf(session),
      ...next,
      at: Date.now(),
    });
  }

  function chooseActive() {
    active = [...sessions.values()].at(-1) ?? null;
  }

  function sessionMetaForMember(memberId, launchOptions = {}) {
    if (typeof options.resolveMember !== 'function') {
      return undefined;
    }
    const member = asRecord(options.resolveMember(memberId));
    if (typeof member['sessionMeta'] !== 'function') {
      return undefined;
    }
    return member['sessionMeta']({
      allowSubSessions: launchOptions.allowSubSessions === true,
    });
  }

  function configOptionIds(session) {
    return new Set(
      session.configOptions
        .map((option) => asRecord(option)['id'])
        .filter((configId) => typeof configId === 'string' && configId !== ''),
    );
  }

  function warnConfigOverride(session, configId) {
    emit(MEMBER_UPDATE_EVENT, {
      type: MEMBER_UPDATE_EVENT,
      pluginId: PLUGIN_ID,
      memberId: session.memberId,
      sessionId: session.sessionId,
      ...conversationOf(session),
      round: session.round,
      kind: 'config',
      text: `警告：成员未报告配置项 ${configId}，跳过覆盖。`,
    });
  }

  function warnConfigValue(session, configId, value) {
    emit(MEMBER_UPDATE_EVENT, {
      type: MEMBER_UPDATE_EVENT,
      pluginId: PLUGIN_ID,
      memberId: session.memberId,
      sessionId: session.sessionId,
      ...conversationOf(session),
      round: session.round,
      kind: 'config',
      text: `警告：成员的配置项 ${configId} 没有「${value}」这个选项，跳过覆盖，按成员自己的默认走。`,
    });
  }

  async function applyConfigOverrides(session) {
    const overrides = configOverridesFrom(session.configOverrides);
    const entries = Object.entries(overrides).filter(
      ([configId, value]) => configId !== '' && typeof value === 'string' && value !== '',
    );
    if (entries.length === 0) {
      return;
    }
    const reportedIds = configOptionIds(session);
    for (const [configId, requested] of entries) {
      if (!reportedIds.has(configId)) {
        warnConfigOverride(session, configId);
        continue;
      }
      // 照成员报的可选值再对一次：思考档不认挑最接近的，别的项不认就跳过提醒，不让整条会话起不来。
      const option = session.configOptions.find((item) => asRecord(item)['id'] === configId);
      const value = fitConfigValue(configId, option, requested);
      if (value === null) {
        warnConfigValue(session, configId, requested);
        continue;
      }
      const setResult = await session.rpc.request('session/set_config_option', {
        sessionId: session.acpSessionId,
        configId,
        ...(session.protocol === 'v2' ? { type: 'id' } : {}),
        value,
      });
      const setRecord = asRecord(setResult);
      if (Array.isArray(setRecord['configOptions'])) {
        session.configOptions = setRecord['configOptions'].map((option) => ({
          ...asRecord(option),
        }));
        emitState(session);
      }
      emitSessionEnv(session);
    }
  }

  function attention(session, reason, title, body, taskComplete) {
    if (reason === 'completed' && session.attentionSent.has(session.round)) {
      return;
    }
    if (reason === 'completed') {
      session.attentionSent.add(session.round);
    }
    emit(MEMBER_ATTENTION_EVENT, {
      type: MEMBER_ATTENTION_EVENT,
      pluginId: PLUGIN_ID,
      memberId: session.memberId,
      sessionId: session.sessionId,
      ...conversationOf(session),
      round: session.round,
      reason,
      title,
      body,
      taskComplete,
      ...(reason === 'completed' && session.lastReply ? { lastReply: session.lastReply } : {}),
    });
  }

  function projectUpdate(session, update) {
    const record = asRecord(update);
    const kind = updateKind(record['sessionUpdate']);
    const text =
      kind === 'message' || kind === 'thought'
        ? textOfContent(record['content'] ?? record['text'])
        : JSON.stringify(record);
    emit(MEMBER_UPDATE_EVENT, {
      type: MEMBER_UPDATE_EVENT,
      pluginId: PLUGIN_ID,
      memberId: session.memberId,
      sessionId: session.sessionId,
      ...conversationOf(session),
      round: session.round,
      kind,
      text,
      // Claude 等成员报的额度重置时刻要按派活认的字段交出去：只看 text 里的 JSON 取不到。
      ...(kind === 'quota' ? { quota: record } : {}),
    });
    // 工具调用、思考、计划都算这一轮真有活动：最后不写 stopReason 也不能当成没回话。
    if (kind !== 'message' && session.replying === true) {
      session.roundActivity = (session.roundActivity ?? 0) + 1;
    }
    if (kind === 'message' && text !== '') {
      if (session.replying === true) session.roundActivity = (session.roundActivity ?? 0) + 1;
      session.conversation.push({ role: 'agent', text });
      // 额度提示走 member/update，不进完成帧的 body：连续的 message 片段拼成一条，
      // 中间插进工具、思考、计划就从下一片起算新的一条；结轮时整句放进 lastReply。
      session.lastReply = session.lastReplyKind === 'message' ? session.lastReply + text : text;
      session.lastReplyKind = 'message';
    } else if (kind !== 'message') {
      // 工具、思考、计划这些更新插进来就切断拼接：下一片 message 从新的一条算起。
      session.lastReplyKind = kind;
    }
    if (kind === 'usage') {
      const costValue = record['cost'];
      const costObject = asRecord(costValue);
      const amount = typeof costObject['amount'] === 'string' ? Number(costObject['amount']) : null;
      const hasTokens = record['used'] !== undefined && record['size'] !== undefined;
      emit(USAGE_UPDATED_EVENT, {
        type: USAGE_UPDATED_EVENT,
        pluginId: PLUGIN_ID,
        memberId: session.memberId,
        sessionId: session.sessionId,
        ...conversationOf(session),
        round: session.round,
        size: hasTokens ? Number(record['size']) : null,
        used: hasTokens ? Number(record['used']) : null,
        cost: amount === null || !Number.isFinite(amount) ? null : amount,
        currency: typeof costObject['currency'] === 'string' ? costObject['currency'] : '',
        estimated: record['estimated'] === true,
        tokenReported: hasTokens,
        costReported: amount !== null && Number.isFinite(amount),
      });
    }
    if (kind === 'compaction') {
      emit(CONTEXT_COMPACTED_EVENT, {
        type: CONTEXT_COMPACTED_EVENT,
        pluginId: PLUGIN_ID,
        memberId: session.memberId,
        sessionId: session.sessionId,
        ...conversationOf(session),
        round: session.round,
        compactionId: String(record['compactionId'] ?? `compact-${session.round}`),
        status: String(record['status'] ?? 'completed'),
        summary: String(record['summary'] ?? text),
      });
    }
  }

  async function handleAgentRequest(session, message) {
    // 会话已停/已删：进程退得慢时可能还有在途的 session/update，别再往界面投影。
    if (session.closed) {
      return {};
    }
    const method = String(message.method);
    if (method === 'session/update') {
      const update = asRecord(asRecord(message.params)['update']);
      // ACP 的 config_option_update：成员自己报配置变了（风回完一句报实际用的模型），
      // 整份换掉、更新右栏「工作环境」，不进时间线（不然每轮多一行「成员配置已更新」）。
      if (update['sessionUpdate'] === 'config_option_update') {
        if (Array.isArray(update['configOptions'])) {
          session.configOptions = update['configOptions'].map((option) => ({
            ...asRecord(option),
          }));
          emitSessionEnv(session);
        }
        return {};
      }
      projectUpdate(session, update);
      return {};
    }
    if (method === 'session/request_permission') {
      return requestPermission(session, asRecord(message.params));
    }
    if (method === 'elicitation/create') {
      return requestAnswer(session, asRecord(message.params));
    }
    return {};
  }

  function firstText(...values) {
    for (const value of values) {
      if (typeof value === 'string' && value.trim() !== '') {
        return value.trim();
      }
    }
    return '';
  }

  /** 成员要跑的原始命令：ACP 放在 rawInput 里，各家字段名不一，取得到哪个用哪个。 */
  function commandOf(rawInput) {
    const command = rawInput['command'] ?? rawInput['cmd'];
    if (Array.isArray(command)) {
      return command.map(String).join(' ');
    }
    return firstText(command, rawInput['script'], rawInput['query'], rawInput['url']);
  }

  function pathsOf(toolCall, rawInput) {
    const found = [];
    for (const location of Array.isArray(toolCall['locations']) ? toolCall['locations'] : []) {
      found.push(asRecord(location)['path']);
    }
    for (const key of ['file_path', 'path', 'notebook_path', 'old_path', 'new_path', 'target']) {
      found.push(rawInput[key]);
    }
    if (Array.isArray(rawInput['paths'])) {
      found.push(...rawInput['paths']);
    }
    return [...new Set(found.filter((item) => typeof item === 'string' && item.trim() !== ''))];
  }

  /** 权限请求 → 审批卡五样。成员没说清的项按保守口径填：不知道能不能撤就记「不能撤」。 */
  function permissionCard(session, toolCall, approvalId) {
    const rawInput = asRecord(toolCall['rawInput']);
    const kind = firstText(toolCall['kind']) || 'other';
    const title = firstText(toolCall['title'], rawInput['description']) || '成员没有说明这一步';
    const verb = TOOL_KIND_VERBS[kind] ?? TOOL_KIND_VERBS.other;
    return {
      id: approvalId,
      approvalId,
      taskId: session.conversationId || session.sessionId,
      source: 'member',
      type: 'approval',
      category: kind === 'delete' ? 'delete' : `acp-${kind}`,
      command: commandOf(rawInput) || title,
      paths: pathsOf(toolCall, rawInput),
      workCopy: session.cwd,
      reversible: READ_ONLY_TOOL_KINDS.has(kind),
      why: title.startsWith(verb)
        ? `${memberLabel(session.memberId)}要${title}`
        : `${memberLabel(session.memberId)}要${verb}：${title}`,
      ifNot: '不允许的话，成员会换个做法或停下来问你。',
      alternative: '成员会换个做法或停下来问你。',
      merge: false,
      memberId: session.memberId,
      ...conversationOf(session),
      toolCallId: firstText(toolCall['toolCallId']),
      title,
      toolKind: kind,
    };
  }

  /** 把审批进度并进执行条里那次工具调用，时间线上的卡和右栏队列看的是同一件事。 */
  function projectApproval(session, toolCallId, approvalId, approval) {
    if (toolCallId === '') {
      return;
    }
    projectUpdate(session, {
      sessionUpdate: 'tool_call_update',
      toolCallId,
      approvalId,
      approval,
    });
  }

  /**
   * 按档直接拒（计划模式计划还没批时的写和执行）：不出卡、不等你，回成员「不允许」；
   * 执行条上那一步标没做成，写明为什么，好让你看得出是计划锁拦的，不是你点的不批准。
   */
  function denyByScope(session, toolCall, options, verdict) {
    const toolCallId = firstText(toolCall['toolCallId']);
    const note = scopeDenyText(verdict);
    if (toolCallId !== '') {
      projectUpdate(session, {
        ...toolCall,
        sessionUpdate: 'tool_call_update',
        toolCallId,
        status: 'failed',
        content: [{ type: 'content', content: { type: 'text', text: note } }],
      });
    }
    log('info', `成员 ${session.memberId} 的一步按计划锁拒了：${firstText(toolCall['title'])}`);
    const optionId = optionFor(options, false);
    return optionId === null
      ? { outcome: { outcome: 'cancelled' } }
      : { outcome: { outcome: 'selected', optionId } };
  }

  /**
   * 成员要做需要批准的动作：先停下，卡片进审批队列，等人批了或拒了再按成员给的选项答复。
   * 只回成员给过的 optionId；批准只用「这一次允许」，不替人点「总是允许」。
   */
  function requestPermission(session, params) {
    const toolCall = asRecord(params['toolCall']);
    const options = (Array.isArray(params['options']) ? params['options'] : []).map(asRecord);
    const kind = firstText(toolCall['kind']) || 'other';
    // kind 由成员自己的适配代码按真实工具生成，模型改不了，可以信；但只读门只放行这四种。
    // 切模式（switch_mode）和其余工具一律出签条，未知 kind 也走这里。
    if (readOnly && READ_ONLY_TOOL_KINDS.has(kind)) {
      const once = options.find(
        (option) => option['kind'] === 'allow_once' && typeof option['optionId'] === 'string',
      );
      // 不选 allow_always：否则退出只读后成员仍会“不问就动手”。
      return once === undefined
        ? { outcome: { outcome: 'cancelled' } }
        : { outcome: { outcome: 'selected', optionId: once['optionId'] } };
    }
    // 会话自己的权限档和工作区（G2）：总开关没开时按档判，能放行的直接回「这一次允许」。
    // 计划还没批的锁总开关开着也照判（scopeForRequest）。
    const scope = scopeForRequest(session.scope ?? null, readOnly);
    const verdict = scopeVerdictFor(
      scope,
      kind,
      pathsOf(toolCall, asRecord(toolCall['rawInput'])),
      session.cwd,
    );
    if (verdict !== null && verdict.decision === 'deny') {
      return denyByScope(session, toolCall, options, verdict);
    }
    if (verdict !== null && verdict.decision === 'allow') {
      const once = options.find(
        (option) => option['kind'] === 'allow_once' && typeof option['optionId'] === 'string',
      );
      // 同样不替人点「总是允许」：换档或换工作区后成员还得照新规矩报上来。
      if (once !== undefined) {
        return { outcome: { outcome: 'selected', optionId: once['optionId'] } };
      }
    }
    permissionSeq += 1;
    const toolCallId = firstText(toolCall['toolCallId']) || `permission-${permissionSeq}`;
    const approvalId = `acp-${session.sessionId}-${toolCallId}-${bootTag}-${permissionSeq.toString(36)}`;
    const card = {
      ...permissionCard(session, { ...toolCall, toolCallId }, approvalId),
      ...scopeCardFields(scope, verdict),
    };
    if (readOnly) {
      card.readOnly = true;
      card.why = '禁止改文件时，写操作一件件给你批';
      card.ifNot = '不批准，这一步就不会执行';
      card.alternative = '先允许改文件，或改成只看不改的操作';
    }
    projectUpdate(session, {
      ...toolCall,
      sessionUpdate: 'tool_call_update',
      toolCallId,
      approvalId,
      approval: 'pending',
    });
    attention(session, 'waiting_approval', '成员等你批准', card.why, false);
    return new Promise((resolve) => {
      session.onIdlePause?.(true);
      session.permissions.set(approvalId, {
        resolve,
        toolCallId,
        title: card.title,
        question: false,
        reply: (allowed) => {
          const optionId = optionFor(options, allowed);
          return optionId === null
            ? { outcome: { outcome: 'cancelled' } }
            : { outcome: { outcome: 'selected', optionId } };
        },
        cancelled: { outcome: { outcome: 'cancelled' } },
      });
      emit(APPROVAL_COMMAND_EVENT, {
        type: APPROVAL_COMMAND_EVENT,
        pluginId: 'approvals',
        op: 'enqueue',
        sessionId: session.sessionId,
        card,
      });
    });
  }

  /**
   * 成员问你一个问题（ACP 的 elicitation/create）：和危险动作一样进审批，不替你答。
   * 默认一直等；设置里定了静默跳过秒数，到点没人答就回成员「取消」，卡片记已失效并写明按设置跳过。
   * 同意回 accept，按成员要的表单填：有默认值的用默认值，是非题填「是」，别的不填；
   * 不同意回 decline，写了理由的由群服务作为你的下一句话发给成员。
   * 问题不是工具调用，执行条里没有现成的那一步，这里补画一步，签条挂在它下面。
   */
  function requestAnswer(session, params) {
    const fields = questionFieldsFrom(params['requestedSchema']);
    permissionSeq += 1;
    const toolCallId = `ask-${permissionSeq.toString(36)}`;
    const approvalId = `acp-${session.sessionId}-${toolCallId}-${bootTag}`;
    const question = firstText(params['message']) || '成员没有写清要问什么';
    // 跳过的时刻随卡交给界面，好写「还剩多少秒」；秒数每张卡现读，0 一直等。
    const skipAt = questionDeadline(Date.now(), questionSkipSeconds());
    const card = {
      id: approvalId,
      approvalId,
      taskId: session.conversationId || session.sessionId,
      source: 'member',
      type: 'approval',
      category: 'question',
      command: question,
      paths: [],
      workCopy: session.cwd,
      reversible: false,
      why: `${memberLabel(session.memberId)}问你：${question}`,
      ifNot: '不同意就回成员「不答应」：成员可能换个做法，也可能停下来再问你。',
      alternative:
        '要答的不止是或否：选「不同意」，把你的回答写在理由里，理由会作为你的下一句话发给成员。',
      merge: false,
      memberId: session.memberId,
      ...conversationOf(session),
      toolCallId,
      title: question,
      toolKind: 'question',
      ...(fields.length > 0 ? { questionFields: fields } : {}),
      ...(skipAt === null ? {} : { skipAt }),
    };
    projectUpdate(session, {
      sessionUpdate: 'tool_call',
      toolCallId,
      title: question,
      kind: 'question',
      status: 'pending',
      approvalId,
      approval: 'pending',
    });
    attention(session, 'waiting_answer', '成员等你回答', card.why, false);
    return new Promise((resolve) => {
      session.onIdlePause?.(true);
      session.permissions.set(approvalId, {
        resolve,
        toolCallId,
        title: question,
        question: true,
        reply: (allowed, answers) => {
          if (!allowed) return { action: 'decline' };
          // 签条上填了就照填的交；没填（老界面、规则代答）或核不过，就照旧交默认值。
          const checked = answers === undefined ? null : questionAnswers(fields, answers);
          return {
            action: 'accept',
            content:
              checked !== null && checked.ok
                ? checked.content
                : acceptContent(params['requestedSchema']),
          };
        },
        cancelled: { action: 'cancel' },
      });
      emit(APPROVAL_COMMAND_EVENT, {
        type: APPROVAL_COMMAND_EVENT,
        pluginId: 'approvals',
        op: 'enqueue',
        sessionId: session.sessionId,
        card,
      });
      armQuestionSkip(session, approvalId, skipAt);
    });
  }

  /** 到点还在等的问答卡静默跳过；已经答了、撤回了的不动。 */
  function armQuestionSkip(session, approvalId, deadline) {
    if (deadline === null) return;
    const now = Date.now();
    const pending = session.permissions.get(approvalId);
    const timer = setTimeout(() => {
      questionTimers.delete(timer);
      if (session.permissions.get(approvalId) !== pending) return;
      session.permissions.delete(approvalId);
      if (session.permissions.size === 0) session.onIdlePause?.(false);
      pending.resolve(pending.cancelled);
      emit(APPROVAL_COMMAND_EVENT, {
        type: APPROVAL_COMMAND_EVENT,
        pluginId: 'approvals',
        op: 'expire',
        sessionId: session.sessionId,
        approvalId,
        reason: QUESTION_SKIPPED_REASON,
        actor: 'acp-driver',
      });
      settleStep(session, pending, approvalId, 'expired');
      emitState(session);
    }, deadline - now);
    questionTimers.add(timer);
  }

  /** 审批进度并进执行条那一步。问你的那一步是驱动补画的，成员不会再更新它，定下来就收尾。 */
  function settleStep(session, pending, approvalId, approval) {
    if (pending.question) {
      projectUpdate(session, {
        sessionUpdate: 'tool_call_update',
        toolCallId: pending.toolCallId,
        approvalId,
        approval,
        status: 'completed',
      });
      return;
    }
    projectApproval(session, pending.toolCallId, approvalId, approval);
  }

  function optionFor(options, allowed) {
    const kinds = allowed ? ['allow_once', 'allow_always'] : ['reject_once', 'reject_always'];
    for (const kind of kinds) {
      const option = options.find((item) => item['kind'] === kind);
      if (option !== undefined && typeof option['optionId'] === 'string') {
        return option['optionId'];
      }
    }
    return null;
  }

  /**
   * 拒绝时把理由（改过再拒还带改后的命令和路径）作为下一条消息交给提申请的成员。
   * ACP 的权限答复本身带不了字，只回 decline 成员就只知道被拒；批准和自动放行不发。
   */
  function deliverRejectNote(session, record, pending) {
    const reason = firstText(record['reason']);
    const command = firstText(record['command']);
    const paths = Array.isArray(record['paths'])
      ? record['paths'].filter((path) => typeof path === 'string' && path !== '')
      : [];
    if (reason === '' && command === '' && paths.length === 0) {
      return;
    }
    const title = firstText(record['title'], pending['title']) || '这一申请';
    const note = [`你申请的「${title}」没批。`];
    if (reason !== '') {
      note.push(`用户说：${reason}。`);
    }
    if (command !== '' || paths.length > 0) {
      const fix = [
        command === '' ? null : `命令 ${command}`,
        paths.length === 0 ? null : `只动 ${paths.join('、')}`,
      ].filter((part) => part !== null);
      note.push(`照这个重新申请：${fix.join('；')}`);
    }
    // 排在这一轮后面：成员答完 decline 收尾，再把这句话作为下一轮的用户消息送进去。
    queueOnSession(session, () => runTurn(session, note.join(''), session.round));
  }

  /** 审批插件发来决定：找到在等的那次请求，按成员给的选项答复，让成员接着跑。 */
  function resolveDecision(payload) {
    const record = asRecord(payload);
    const approvalId = typeof record['approvalId'] === 'string' ? record['approvalId'] : '';
    const wantedMember = typeof record['memberId'] === 'string' ? record['memberId'] : '';
    const wantedSession = typeof record['sessionId'] === 'string' ? record['sessionId'] : '';
    for (const session of sessions.values()) {
      const pending = session.permissions.get(approvalId);
      if (pending === undefined) {
        continue;
      }
      if (wantedMember !== '' && wantedMember !== session.memberId) {
        continue;
      }
      if (wantedSession !== '' && wantedSession !== session.sessionId) {
        continue;
      }
      session.permissions.delete(approvalId);
      if (session.permissions.size === 0) session.onIdlePause?.(false);
      if (pauseState.all || pauseState.members.has(session.memberId)) {
        pending.resolve(pending.cancelled);
        emit(APPROVAL_COMMAND_EVENT, {
          type: APPROVAL_COMMAND_EVENT,
          pluginId: 'approvals',
          op: 'withdraw',
          memberId: session.memberId,
          sessionId: session.sessionId,
          approvalId,
          reason: '这个成员停着，签条已撤回',
        });
        settleStep(session, pending, approvalId, 'withdrawn');
        attention(
          session,
          'aborted',
          '这个成员停着，签条已撤回',
          '这个成员停着，签条已撤回',
          false,
        );
        emitState(session);
        return;
      }
      const allowed = record['allowed'] === true;
      pending.resolve(pending.reply(allowed, record['answers']));
      const approval = !allowed ? 'rejected' : record['auto'] === true ? 'auto' : 'approved';
      settleStep(session, pending, approvalId, approval);
      if (!allowed) {
        deliverRejectNote(session, record, pending);
      }
      emitState(session);
      return;
    }
  }

  /**
   * 成员不再等了：挂着的请求一律答「取消」，卡片留作记录。本轮结束、停止、关会话记「撤回」（withdrawn）；
   * 成员进程自己退了记「已失效」（expired）。两种都移出等你批准的队列，不能再批。
   */
  function settlePermissions(session, reason, outcome = 'withdrawn') {
    for (const [approvalId, pending] of [...session.permissions]) {
      session.permissions.delete(approvalId);
      if (session.permissions.size === 0) session.onIdlePause?.(false);
      pending.resolve(pending.cancelled);
      emit(APPROVAL_COMMAND_EVENT, {
        type: APPROVAL_COMMAND_EVENT,
        pluginId: 'approvals',
        op: outcome === 'expired' ? 'expire' : 'withdraw',
        sessionId: session.sessionId,
        approvalId,
        reason,
      });
      settleStep(session, pending, approvalId, outcome);
    }
  }

  /** 成员进程自己退了（崩溃、被外面杀掉）：我们关的会话先标了 closed，不算。 */
  function memberExited(session) {
    if (session.closed) {
      return;
    }
    // 已经入账的会话才算「成员已退出」：握手没走完就退的进程由启动失败那条路单独报错。
    // 不管在不在回话都播报一次，群服务好把「在回话」清掉；每个会话只报一次，stdout 的 close 可能重入。
    const accounted = sessions.has(session.sessionId);
    if (accounted && session.exitAttentionSent !== true) {
      session.exitAttentionSent = true;
      if (session.replying === true) {
        attention(
          session,
          'aborted',
          '成员已退出',
          '成员进程中途退出了，这一轮已中断，请重新发一次。',
          false,
        );
      } else {
        attention(
          session,
          'aborted',
          '成员已退出',
          '成员进程已退出，会话已关闭，请重新发一次。',
          false,
        );
      }
    }
    if (session.permissions.size > 0) {
      log(
        'warn',
        `成员 ${session.memberId} 的进程退出了，挂着的 ${session.permissions.size} 张审批卡标成已失效`,
      );
    }
    // 挂着的待批卡走轮次结束那条路撤回：进程都没了不能再等人批，审批队列不能一直挂着。
    settlePermissions(session, '成员进程已退出，这张卡没人等了', 'expired');
    // 进程已经没了，句柄和流量记录一起收掉，别留空占的登记。
    try {
      void Promise.resolve(session.job?.dispose()).catch(() => undefined);
    } catch {
      // dispose 同步抛错也不能挡住后面的清理。
    }
    traffic.clearTraffic(session.sessionId);
    // 进程没了，会话就失效：已入账的会话先发一条 closed 让界面标成已关，再从 sessions 清掉并记下编号。
    // 之后按这个编号发话会明确报错，既不会把话写进已断的管道，也不会悄悄重开一个进程、把这一会话的上下文丢掉。
    if (accounted) emitState(session, 'closed');
    sessions.delete(session.sessionId);
    deadSessions.add(session.sessionId);
    if (active === session) {
      chooseActive();
    }
  }

  function memberOf(payload) {
    if (typeof payload?.memberId === 'string' && payload.memberId !== '') {
      return payload.memberId;
    }
    const sessionId = typeof payload?.sessionId === 'string' ? payload.sessionId : '';
    return sessionOwner.get(sessionId) ?? DEFAULT_MEMBER_ID;
  }

  function canMove(memberId, payload) {
    // 暂停判定先于内部重放直通：重放到一半再按暂停，后续命令必须停下。
    if (pauseState.all || pauseState.members.has(memberId)) return false;
    if (payload?.[REPLAY] === true) return true;
    // 闸门按成员记：恢复甲时，乙丙的新命令照常发，不塞进甲的重放队。
    return !pauseState.resuming.has(memberId);
  }

  function emitReadOnly(options = {}) {
    ctx.emit(ACP_READ_ONLY_EVENT, {
      type: ACP_READ_ONLY_EVENT,
      pluginId: PLUGIN_ID,
      enabled: readOnly,
      pending: options.pending === true,
      announce: options.announce !== false,
      stoppedMembers: [...pauseState.members.entries()]
        .filter(([, pause]) => pause.reason === 'readonly')
        .map(([memberId]) => memberLabel(memberId)),
      modeFailures: [...readOnlyModeFailures].map((memberId) => memberLabel(memberId)),
    });
  }

  function permissionModeOption(session) {
    // 只认成员明确上报的 mode 配置 id，不靠 permission/approval 等模糊猜测。
    return session.configOptions.find((option) => asRecord(option)['id'] === 'mode');
  }

  function permissionModeValue(option) {
    const record = asRecord(option);
    return firstText(record['value'], record['currentValue'], record['current']);
  }

  function askEveryTimeValue(option) {
    const record = asRecord(option);
    const choices = Array.isArray(record['options']) ? record['options'].map(asRecord) : [];
    // 只精确认成员给出的模式 id/value 为 ask；always、prompt 等名字一律不猜。
    const asked = choices.find((choice) => {
      const id = firstText(choice['id']);
      const value = firstText(choice['value']);
      return id === 'ask' || value === 'ask';
    });
    return asked === undefined ? '' : firstText(asked['value'], asked['id']);
  }

  async function setPermissionMode(session, value) {
    const option = permissionModeOption(session);
    const configId = firstText(asRecord(option)['id']);
    if (configId === '' || value === '') return;
    if (permissionModeValue(option) === value) return;
    const result = await session.rpc.request('session/set_config_option', {
      sessionId: session.acpSessionId,
      configId,
      ...(session.protocol === 'v2' ? { type: 'id' } : {}),
      value,
    });
    const next = asRecord(result);
    if (Array.isArray(next['configOptions'])) {
      session.configOptions = next['configOptions'].map(asRecord);
    } else {
      session.configOptions = session.configOptions.map((item) =>
        asRecord(item)['id'] === configId ? { ...asRecord(item), value } : item,
      );
    }
    emitSessionEnv(session);
    // 不在这里推状态：新会话还没登记进 sessions，避免先推一份“不存在”的运行态。
  }

  /**
   * 记下这次发话带来的权限档和工作区（没带就保持原来记的），需要时把成员切到「每次都问」，
   * 好让工作区外的每一步都报上来由 requestPermission 判；不再需要时切回成员原来的模式。
   * 总开关「禁止改文件」开着时模式归它管，这里只记档位不切。切不动不挡发话，记一笔日志。
   */
  async function applySessionScope(session, payload) {
    const next = scopeFromPayload(payload);
    if (next !== null) session.scope = next;
    if (readOnly) return;
    const option = permissionModeOption(session);
    const askValue = askEveryTimeValue(option);
    try {
      if (scopeNeedsAskMode(session.scope ?? null)) {
        if (askValue === '') {
          if (session.scopeAskMissing !== true) {
            session.scopeAskMissing = true;
            log(
              'warn',
              `成员 ${session.memberId} 没有每次都问的模式：工作区和档位只能管它报上来的那几步`,
            );
          }
          return;
        }
        if (permissionModeValue(option) === askValue) return;
        if (session.scopePreviousMode === undefined) {
          session.scopePreviousMode = permissionModeValue(option);
        }
        await setPermissionMode(session, askValue);
        return;
      }
      if (session.scopePreviousMode === undefined) return;
      const previous = session.scopePreviousMode;
      delete session.scopePreviousMode;
      // 期间你自己改过模式就不强行改回。
      if (askValue !== '' && permissionModeValue(option) === askValue && previous !== '') {
        await setPermissionMode(session, previous);
      }
    } catch (error) {
      log('warn', `成员 ${session.memberId} 按权限档切模式没成：${errorReason(error)}`);
    }
  }

  async function applyReadOnlyToSession(session) {
    const option = permissionModeOption(session);
    const askValue = askEveryTimeValue(option);
    if (readOnly) {
      if (askValue === '') {
        throw new Error('没法只读：成员没有每次都问的模式');
      }
      if (!readOnlyPreviousModes.has(session.memberId)) {
        readOnlyPreviousModes.set(session.memberId, permissionModeValue(option));
      }
      await setPermissionMode(session, askValue);
      return true;
    }
    if (!readOnlyPreviousModes.has(session.memberId)) return true;
    const previous = readOnlyPreviousModes.get(session.memberId);
    if (option === undefined) {
      readOnlyModeFailures.add(session.memberId);
      log('warn', `成员 ${session.memberId} 退出只读后没能恢复原来的模式：成员没有上报模式项`);
      return false;
    }
    // 只读期间用户自己改过模式就不强行改回；否则按成员记下的原值恢复。
    if (permissionModeValue(option) === askValue) {
      await setPermissionMode(session, previous);
    }
    readOnlyPreviousModes.delete(session.memberId);
    return true;
  }

  async function flushPendingReadOnly() {
    if (pauseState.pendingReadOnly === null) return;
    const value = pauseState.pendingReadOnly;
    pauseState.pendingReadOnly = null;
    emitReadOnly({ pending: false, announce: false });
    await setReadOnly(value);
  }

  async function setReadOnly(value) {
    readOnly = value === true;
    readOnlyModeFailures = new Set();
    const failedMembers = new Set();
    emitReadOnly({ announce: false });
    for (const session of [...sessions.values()]) {
      try {
        const restored = await applyReadOnlyToSession(session);
        if (!restored) failedMembers.add(session.memberId);
        // 已登记会话的模式值变了就推新状态；新会话仍等 sessions.set 后统一推。
        emitState(session);
      } catch (error) {
        failedMembers.add(session.memberId);
        if (!readOnly) readOnlyModeFailures.add(session.memberId);
        log('warn', `成员 ${session.memberId} 没法只读：${errorReason(error)}`);
      }
    }
    if (readOnly) {
      for (const memberId of failedMembers) {
        await pauseMember(memberId, 'readonly');
      }
    } else {
      const readonlyMembers = [...pauseState.members.entries()]
        .filter(([, pause]) => pause.reason === 'readonly')
        .map(([memberId]) => memberId);
      for (const memberId of readonlyMembers) {
        await resumeMember(memberId);
      }
    }
    emitReadOnly();
  }

  function emitPause(summary = null) {
    const pendingCount = [...pauseState.pending.values()].reduce(
      (count, queue) => count + queue.filter((item) => item['op'] === 'prompt').length,
      0,
    );
    ctx.emit(ACP_PAUSE_EVENT, {
      type: ACP_PAUSE_EVENT,
      pluginId: PLUGIN_ID,
      paused: pauseState.all,
      startedAt: pauseState.startedAt,
      stoppedRounds: summary?.stoppedRounds ?? pauseState.stoppedRounds,
      blockedPrompts: summary?.blockedPrompts ?? pauseState.blockedPrompts,
      stoppedMembers: [...pauseState.stoppedMembers],
      details: [...pauseState.details],
      members: [...pauseState.members.entries()].map(([memberId, pause]) => ({
        memberId,
        startedAt: pause.startedAt,
        stoppedRounds: pause.stoppedRounds,
        blockedPrompts: pause.blockedPrompts,
        reason: pause.reason,
      })),
      pendingCount,
    });
  }

  function queueWhilePaused(payload) {
    const memberId = memberOf(payload);
    const sessionId =
      typeof payload?.sessionId === 'string' && payload.sessionId !== ''
        ? payload.sessionId
        : 'idle';
    log('info', `暂停先排队：成员 ${memberId}，会话 ${sessionId}：已入队`);
    const queue = pauseState.pending.get(memberId) ?? [];
    queue.push({ ...payload, memberId });
    pauseState.pending.set(memberId, queue);
    if (payload['op'] === 'prompt') {
      if (pauseState.all) {
        pauseState.blockedPrompts += 1;
        const text = typeof payload['text'] === 'string' ? payload['text'].trim() : '';
        pauseState.details.push(
          `${memberLabel(memberId)}：${text === '' ? '一条消息在等恢复' : text.slice(0, 120)}`,
        );
      }
      const pause = pauseState.members.get(memberId);
      if (pause !== undefined) pause.blockedPrompts += 1;
    }
    emitPause();
  }

  function requeueAtFront(payload) {
    const memberId = memberOf(payload);
    const queue = pauseState.pending.get(memberId) ?? [];
    queue.unshift({ ...payload, memberId });
    pauseState.pending.set(memberId, queue);
  }

  function requeueReplayRemainder(memberId, items) {
    if (items.length === 0) return;
    const queue = pauseState.pending.get(memberId) ?? [];
    // 启动中被叫停的原命令已经由 abortStarting 放回队首；剩余条接在它后面、新命令前面。
    const replayPrefix = queue[0]?.[REPLAY] === true ? 1 : 0;
    pauseState.pending.set(memberId, [
      ...queue.slice(0, replayPrefix),
      ...items,
      ...queue.slice(replayPrefix),
    ]);
    emitPause();
  }

  /** 叫停正在起的会话：置状态、杀进程、清 starting、结清签条、发 attention、原命令回队。 */
  async function abortStarting(startEntry, session) {
    // 卸载时已经收掉进程并结清了登记：启动流程随后走到检查点也不能再杀一遍或补播报。
    if (startEntry.disposed === true) return null;
    startEntry.aborted = true;
    starting.delete(startEntry.sessionId);
    let killed = false;
    if (session !== undefined) {
      session.closed = true;
      settlePermissions(session, '成员进程已暂停');
      session.job.killParent();
      await session.job.dispose();
      attention(session, 'aborted', '成员已暂停', '这一轮已停止。', false);
      killed = true;
    } else if (startEntry.job !== undefined) {
      startEntry.job.killParent();
      await startEntry.job.dispose();
      killed = true;
    }
    requeueAtFront(startEntry.command);
    // 真杀掉之后才计停下轮数，杀之前被叫停的不算。
    if (killed) countStoppedRound(startEntry.memberId);
    emitPause();
    return null;
  }

  function countStoppedRound(memberId) {
    if (pauseState.all) {
      pauseState.stoppedRounds += 1;
      pauseState.stoppedMembers.add(memberId);
      pauseState.details.push(`${memberLabel(memberId)}：停下了在回的那一轮`);
    }
    const pause = pauseState.members.get(memberId);
    if (pause !== undefined) pause.stoppedRounds += 1;
  }

  async function killSession(session, reason = 'closed') {
    if (session === null || session.closed) return false;
    session.closed = true;
    settlePermissions(session, reason === 'pause' ? '成员进程已暂停' : '成员进程已结束');
    session.job.killParent();
    await session.job.dispose();
    emitState(session, 'closed');
    traffic.clearTraffic(session.sessionId);
    sessions.delete(session.sessionId);
    failedStarts.delete(session.sessionId);
    if (reason === 'pause') {
      pausedSessions.set(session.sessionId, session.memberId);
      attention(session, 'aborted', '成员已暂停', '这一轮已停止。', false);
    } else {
      deadSessions.add(session.sessionId);
    }
    if (active === session) chooseActive();
    return true;
  }

  function markStartingStopped(memberIds) {
    for (const entry of starting.values()) {
      if (memberIds === null || memberIds.has(entry.memberId)) {
        entry.stopRequested = true;
      }
    }
  }

  async function pauseAll() {
    if (pauseState.all) return;
    pauseState.all = true;
    pauseState.startedAt = Date.now();
    pauseState.blockedPrompts = 0;
    pauseState.stoppedRounds = 0;
    pauseState.stoppedMembers.clear();
    pauseState.details = [];
    markStartingStopped(null);
    for (const session of [...sessions.values()]) {
      if (await killSession(session, 'pause')) {
        countStoppedRound(session.memberId);
      }
    }
    emitPause();
  }

  async function pauseMember(memberId, reason = 'manual') {
    if (memberId === '') return;
    const previous = pauseState.members.get(memberId);
    if (previous !== undefined) {
      // 人主动暂停优先级更高：退出只读不能把人自己停的成员放走。
      if (reason === 'manual' && previous.reason !== 'manual') {
        previous.reason = 'manual';
        emitPause();
        emitReadOnly({ announce: false });
      }
      return;
    }
    const pause = { startedAt: Date.now(), stoppedRounds: 0, blockedPrompts: 0, reason };
    pauseState.members.set(memberId, pause);
    markStartingStopped(new Set([memberId]));
    for (const session of [...sessions.values()]) {
      if (session.memberId === memberId && (await killSession(session, 'pause'))) {
        countStoppedRound(memberId);
      }
    }
    emitPause();
    if (reason === 'readonly') emitReadOnly({ announce: false });
  }

  async function waitStarting(memberIds) {
    const entries = [...starting.values()].filter(
      (entry) => memberIds === null || memberIds.has(entry.memberId),
    );
    await Promise.all(entries.map((entry) => entry.done));
  }

  function clearPausedSessions(memberId) {
    for (const [sessionId, owner] of [...pausedSessions]) {
      if (owner === memberId) pausedSessions.delete(sessionId);
    }
  }

  function reportReplayFailure(memberId, item, error) {
    attention(
      {
        memberId,
        sessionId: typeof item['sessionId'] === 'string' ? item['sessionId'] : '',
        conversationId: typeof item['conversationId'] === 'string' ? item['conversationId'] : '',
        round: 0,
        attentionSent: new Set(),
      },
      'aborted',
      '恢复后这句没发出去',
      `请重新发一次：${errorReason(error)}`,
      false,
    );
  }

  async function replayMember(memberId) {
    const queue = pauseState.pending.get(memberId) ?? [];
    pauseState.pending.delete(memberId);
    emitPause();
    try {
      for (let index = 0; index < queue.length; index += 1) {
        if (pauseState.all || pauseState.members.has(memberId)) {
          requeueReplayRemainder(memberId, queue.slice(index));
          break;
        }
        const item = queue[index];
        try {
          await handle({ ...item, memberId, [REPLAY]: true });
        } catch (error) {
          reportReplayFailure(memberId, item, error);
        }
      }
    } finally {
      // 完整重开、失败、没得重开都清旧号；中途再暂停的会话要留给下一次恢复。
      if (!pauseState.all && !pauseState.members.has(memberId)) {
        clearPausedSessions(memberId);
      }
    }
  }

  async function resumePaused() {
    await waitStarting(null);
    const members = new Set([...pauseState.pending.keys(), ...pausedSessions.values()]);
    for (const memberId of members) {
      if (!pauseState.members.has(memberId)) pauseState.resuming.add(memberId);
    }
    pauseState.all = false;
    pauseState.startedAt = null;
    emitPause();
    try {
      // 重放时新命令继续入队；循环排到各队为空，原队先、新队后。
      while (!pauseState.all && pauseState.pending.size > 0) {
        const next = [...pauseState.pending.keys()].filter(
          (memberId) => !pauseState.members.has(memberId),
        );
        if (next.length === 0) break;
        for (const memberId of next) {
          await replayMember(memberId);
        }
      }
    } finally {
      pauseState.resuming.clear();
      emitPause();
    }
    if (!pauseState.all && pauseState.resuming.size === 0) await flushPendingReadOnly();
  }

  async function resumeMember(memberId) {
    const pause = pauseState.members.get(memberId);
    if (pause === undefined) return;
    pauseState.members.delete(memberId);
    emitPause();
    if (pause.reason === 'readonly') emitReadOnly({ announce: false });
    if (!pauseState.all) {
      await waitStarting(new Set([memberId]));
      pauseState.resuming.add(memberId);
      emitPause();
      try {
        while (
          !pauseState.all &&
          !pauseState.members.has(memberId) &&
          pauseState.pending.has(memberId)
        ) {
          await replayMember(memberId);
        }
        if (!pauseState.all && !pauseState.members.has(memberId)) {
          clearPausedSessions(memberId);
        }
      } finally {
        pauseState.resuming.delete(memberId);
        emitPause({
          stoppedRounds: pause.stoppedRounds,
          blockedPrompts: pause.blockedPrompts,
        });
      }
    }
    if (!pauseState.all && pauseState.resuming.size === 0) await flushPendingReadOnly();
  }

  async function ensureSession(payload) {
    const memberId = memberOf(payload);
    if (!canMove(memberId, payload)) {
      if (payload[REPLAY] !== true) {
        queueWhilePaused({
          ...payload,
          memberId,
          op: typeof payload?.['op'] === 'string' ? payload['op'] : 'start',
        });
      }
      return null;
    }
    const requested =
      typeof payload?.sessionId === 'string' && payload.sessionId !== '' ? payload.sessionId : null;
    if (requested !== null && deadSessions.has(requested)) {
      // 失效会话是常态（成员每轮重连都会撞上）：调用方照常拿到失败，
      // 但打上标记让命令入口的兜底播报静默跳过，不再每轮弹「ACP 命令失败」。
      log('info', `会话已失效：成员 ${memberId}，会话 ${requested}：成员进程已退出`);
      const error = new Error(`成员已退出，会话 ${requested} 已失效，请重新发一次`);
      error.sessionUnavailable = true;
      throw error;
    }
    if (requested === null && active !== null) {
      // active 只属于启动它的成员，不能把别人的话塞进去。
      return active.memberId === memberId ? active : await start(payload);
    }
    if (requested !== null && sessions.has(requested) && !failedStarts.has(requested)) {
      active = sessions.get(requested);
      return active;
    }
    return await start(payload);
  }

  async function start(payload) {
    const memberId = memberOf(payload);
    if (!canMove(memberId, payload)) {
      if (payload[REPLAY] !== true) queueWhilePaused({ ...payload, memberId });
      return null;
    }
    const hasSessionId = typeof payload?.sessionId === 'string' && payload.sessionId !== '';
    const requestedSessionId = shouldResumeSession(payload) ? payload.sessionId : null;
    // 派活新会话仍用派活的编号当对外会话号，只是不拿它去 members 续接；
    // 驱动重启后这个编号已经不在 sessions 里，真续接仍走老路。
    const sessionId = hasSessionId ? payload.sessionId : `${memberId}@未命名`;
    sessionOwner.set(sessionId, memberId);
    // 同一会话快速连发两次启动：不覆盖正在起的那一个，等它出结果，不另起进程。
    const inFlight = starting.get(sessionId);
    if (inFlight !== undefined) {
      const result = await inFlight.done;
      if (inFlight.error !== undefined) throw inFlight.error;
      return result;
    }
    let finishStarting;
    const done = new Promise((resolve) => {
      finishStarting = resolve;
    });
    const startEntry = {
      memberId,
      sessionId,
      stopRequested: false,
      command: { ...payload, memberId },
      done,
      finish: finishStarting,
      result: undefined,
      error: undefined,
      aborted: false,
      disposed: false,
    };
    starting.set(sessionId, startEntry);

    let job;
    let session;
    const startAt = Date.now();
    let initAt = 0;
    try {
      const cwdResolution = await resolveStartCwd(payload, sessionId);
      if (startEntry.stopRequested) {
        return await abortStarting(startEntry);
      }
      const cwd = cwdResolution.cwd;
      const sessionMeta = sessionMetaForMember(memberId, payload);
      if (requestedSessionId !== null && sessions.has(requestedSessionId)) {
        await close({ sessionId: requestedSessionId });
        if (startEntry.stopRequested) {
          return await abortStarting(startEntry);
        }
      }
      const pidFile =
        typeof payload?.pidFile === 'string' && payload.pidFile !== '' ? payload.pidFile : null;
      const env = { ...process.env };
      // 基座跑在 Electron 主进程，process.execPath 是 electron.exe；
      // 假成员是 Node 脚本，必须让同一个可执行文件按纯 Node 模式启动。
      env['ELECTRON_RUN_AS_NODE'] = '1';
      if (pidFile !== null) {
        env['FAKE_AGENT_PID_FILE'] = pidFile;
      }
      const logFile =
        typeof payload?.logFile === 'string' && payload.logFile !== '' ? payload.logFile : null;
      if (logFile !== null) {
        env['FAKE_AGENT_LOG_FILE'] = logFile;
      }
      // 启动参数从成员注册表取；成员没接启动命令就回失败，只有单测才回落到假成员脚本。
      // 单次覆盖只来自本次 acp/start 载荷，不写回注册表默认值。
      const launchOverrides = {};
      if (typeof payload?.model === 'string' && payload.model !== '') {
        launchOverrides.model = payload.model;
      }
      if (typeof payload?.effort === 'string' && payload.effort !== '') {
        launchOverrides.effort = payload.effort;
      }
      const payloadOverrides = configOverridesFrom(payload?.configOverrides);
      Object.assign(launchOverrides, payloadOverrides);
      const resolvedRaw =
        typeof options.resolveLaunch === 'function'
          ? options.resolveLaunch(memberId, launchOverrides)
          : null;
      const resolvedRecord = asRecord(resolvedRaw);
      const resolvedLaunch =
        'launch' in resolvedRecord ? asRecord(resolvedRecord['launch']) : resolvedRecord;
      const sessionConfigOverrides = {
        ...configOverridesFrom(options.configOverrides),
        ...payloadOverrides,
        ...configOverridesFrom(resolvedRecord['configOverrides']),
      };
      // 启动命令先看成员登记，再看驱动自己的默认（单测里显式给的那份）；都没有才算没接启动命令。
      const launchCommand =
        typeof resolvedLaunch.command === 'string' && resolvedLaunch.command !== ''
          ? resolvedLaunch.command
          : typeof options.agentCommand === 'string' && options.agentCommand !== ''
            ? options.agentCommand
            : null;
      const launchArgs = Array.isArray(resolvedLaunch.args)
        ? resolvedLaunch.args
        : Array.isArray(options.agentArgs)
          ? options.agentArgs
          : null;
      if (launchCommand === null && launchArgs === null) {
        // 只登记了元数据、没有启动命令的成员起不了会话。假成员脚本只在单测里顶一下，
        // 正式用直接回失败，不把假成员的回复当成这个成员说的话。
        if (!inUnitTestEnvironment()) {
          throw noLaunchError(memberId);
        }
      }
      // 单次覆盖（模型、思考档）没生效时照默认配置起，但要提醒用户这一轮不是他选的那个模型。
      if (resolvedRecord['unsupported'] === true) {
        notifyOverrideUnsupported(memberId, sessionId, resolvedRecord);
      }
      const agentCommand = launchCommand ?? process.execPath;
      const agentArgs = launchArgs ?? defaultAgentArgs();
      if (options.e2eFakeMembers === true) {
        const fakeArgs = defaultAgentArgs();
        const isFakeLaunch =
          agentCommand === process.execPath &&
          Array.isArray(agentArgs) &&
          fakeArgs.every((arg, index) => agentArgs[index] === arg);
        if (!isFakeLaunch) {
          throw new Error(`e2e 环境拒绝启动成员 ${memberId} 的真驱动：${agentCommand}`);
        }
      }
      const childEnv = mergeLaunchEnv(env, resolvedLaunch);
      try {
        job = await resources.job.spawn(agentCommand, agentArgs, {
          cwd,
          env: childEnv,
        });
      } catch (error) {
        if (cwdResolution.requested === true && cwdResolution.checked === false) {
          throw cwdError(
            `成员进程无法在指定工作目录启动：${cwd}（${errorReason(error)}）`,
            payload,
          );
        }
        throw error;
      }
      // 进程句柄先记在 startEntry 上：中途叫停或插件卸载时，能直接收掉这个还在起的子进程。
      startEntry.job = job;
      // 立刻接住 stderr：成员可能一句话没说完就退，晚一步这段就丢了。
      const memberProcess = watchMemberProcess(job);
      if (startEntry.stopRequested) {
        return await abortStarting(startEntry);
      }
      session = {
        memberId,
        // sessionId 是调用方用来找这条会话的编号；acpSessionId 是成员自己给的，只在 ACP 调用里用。
        // 真成员续不上旧会话时会另给新号，两者分开存，调用方原来的编号照样找得到。
        sessionId,
        acpSessionId: requestedSessionId ?? 'fake-session',
        conversationId: typeof payload?.conversationId === 'string' ? payload.conversationId : '',
        cwd,
        round: 0,
        conversation: [],
        /** 这一轮成员最后一条 kind=message 的正文：完成帧据此带出，派活从它认额度用完。 */
        lastReply: '',
        /** 上一段正文属于哪类更新：连续 message 片段拼一条，别的更新插进来就断开。 */
        lastReplyKind: '',
        attentionSent: new Set(),
        /** 这一会话里已经记过日志的坏行与时间：短时间重复的横幅不再刷屏。 */
        malformedLines: new Map(),
        mcpServers: mcpServersForRpc(payload),
        job,
        rpc: null,
        protocol: 'v2',
        configOptions: [],
        configOverrides: sessionConfigOverrides,
        permissions: new Map(),
        turns: Promise.resolve(),
        closed: false,
        cancelRequested: false,
        replying: false,
        exitAttentionSent: false,
      };
      session.rpc = createRpc(
        job.stdin,
        job.stdout,
        (message) => handleAgentRequest(session, message),
        {
          memberId,
          recordTraffic: (direction, raw) => {
            try {
              traffic.record(session.sessionId, direction, raw, { memberId: session.memberId });
            } catch {
              // 流量记录失败不能影响 ACP 收发。
            }
          },
          onClose: () => memberExited(session),
          onActivity: () => session.onActivity?.(),
          exitReason: () => memberProcess.reason(),
          onMalformedLine: (raw) => {
            const line = typeof raw === 'string' ? raw : String(raw);
            const now = Date.now();
            const loggedAt = session.malformedLines.get(line);
            if (loggedAt !== undefined && now - loggedAt < MALFORMED_LINE_LOG_WINDOW_MS) {
              return;
            }
            // 只留窗口内的行：长会话里成员每轮都打横幅，也不能把见过的每一行一直攒着。
            for (const [seen, at] of session.malformedLines) {
              if (now - at >= MALFORMED_LINE_LOG_WINDOW_MS) {
                session.malformedLines.delete(seen);
              }
            }
            session.malformedLines.set(line, now);
            log(
              'warn',
              `成员 ${memberId} 的会话 ${session.sessionId} 往标准输出打了一行不是 JSON 的内容，已忽略：${line.slice(0, 200)}`,
            );
          },
        },
      );
      const init = await session.rpc.request('initialize', {
        protocolVersion: 1,
        clientCapabilities: {},
        clientInfo: { name: 'feng', version: '0.0.0' },
      });
      initAt = Date.now();
      if (startEntry.stopRequested) {
        return await abortStarting(startEntry, session);
      }
      session.protocol = asRecord(init)['protocolVersion'] === 1 ? 'v1' : 'v2';
      let created = null;
      let loadFailure = null;
      let resumeFailure = null;
      if (requestedSessionId !== null) {
        if (session.protocol === 'v1') {
          created = await session.rpc
            .request('session/load', {
              sessionId: requestedSessionId,
              mcpServers: session.mcpServers,
            })
            .catch((error) => {
              loadFailure = error;
              return null;
            });
        }
        if (startEntry.stopRequested) {
          return await abortStarting(startEntry, session);
        }
        created ??= await session.rpc
          .request('session/resume', {
            sessionId: requestedSessionId,
            mcpServers: session.mcpServers,
          })
          .catch((error) => {
            resumeFailure = error;
            return null;
          });
      }
      if (startEntry.stopRequested) {
        return await abortStarting(startEntry, session);
      }
      // 带会话号来续接，session/load、session/resume 都没成：转去新建之前先告诉用户续不上、各自失败在哪，
      // 免得会话悄悄换了号、上一会话的上下文丢了，用户却不知道。
      if (requestedSessionId !== null && created === null) {
        const failures = [
          loadFailure !== null ? `session/load：${errorReason(loadFailure)}` : null,
          resumeFailure !== null ? `session/resume：${errorReason(resumeFailure)}` : null,
        ].filter((text) => text !== null);
        attention(
          session,
          'aborted',
          '成员会话续不上，已新建会话',
          `原会话 ${requestedSessionId} 续不上，已新建会话。失败原因：${failures.join('；')}`,
          false,
        );
      }
      const sessionNewAt = Date.now();
      created ??= await session.rpc.request(
        'session/new',
        {
          cwd,
          mcpServers: session.mcpServers,
          ...(sessionMeta !== undefined ? { _meta: sessionMeta } : {}),
        },
        sessionNewTimeoutMs(),
      );
      if (startEntry.stopRequested) {
        return await abortStarting(startEntry, session);
      }
      const createdRecord = asRecord(created);
      session.acpSessionId = String(createdRecord['sessionId'] ?? session.acpSessionId);
      // 派活新会话虽然不续接，对外仍用派活给的编号，派活和界面才找得到这条会话。
      session.sessionId = hasSessionId ? sessionId : session.acpSessionId;
      // 成员没给会话号时，对外真正用的是它自己报的号；这里补齐归属，稍后只带会话号的命令才判得准。
      sessionOwner.set(session.sessionId, memberId);
      if (Array.isArray(createdRecord['configOptions'])) {
        session.configOptions = createdRecord['configOptions'].map((option) => ({
          ...asRecord(option),
        }));
      }
      if (process.env['ACP_SESSION_NEW_LOG_TIMING'] === '1') {
        log(
          'info',
          `起会话用时：${memberId}，会话 ${sessionId}，initialize ${initAt - startAt} 毫秒，session/new ${Date.now() - sessionNewAt} 毫秒，合计 ${Date.now() - startAt} 毫秒`,
        );
      }
      failedStarts.delete(sessionId);
      await applyConfigOverrides(session);
      if (startEntry.stopRequested) {
        return await abortStarting(startEntry, session);
      }
      try {
        const restored = await applyReadOnlyToSession(session);
        if (!restored) {
          log('warn', `成员 ${memberId} 退出只读后没能恢复原来的模式：成员没有上报模式项`);
        }
      } catch (error) {
        if (readOnly) {
          // 新会话切不成只读：进程不起账，原命令回队，成员按“没法只读”停下。
          await pauseMember(memberId, 'readonly');
          return await abortStarting(startEntry, session);
        }
        readOnlyModeFailures.add(memberId);
        log('warn', `成员 ${memberId} 退出只读后没能恢复原来的模式：${errorReason(error)}`);
      }
      if (startEntry.stopRequested) {
        return await abortStarting(startEntry, session);
      }
      starting.delete(sessionId);
      sessions.set(session.sessionId, session);
      pausedSessions.delete(session.sessionId);
      deadSessions.delete(session.sessionId);
      active = session;
      emitState(session);
      emitSessionEnv(session);
      startEntry.result = session;
      return session;
    } catch (error) {
      startEntry.error = error;
      failedStarts.add(sessionId);
      if (process.env['ACP_SESSION_NEW_LOG_TIMING'] === '1') {
        log(
          'warn',
          `起会话用时（失败）：${memberId}，会话 ${sessionId}，initialize ${initAt === 0 ? '未完成' : initAt - startAt + ' 毫秒'}，合计 ${Date.now() - startAt} 毫秒：${errorReason(error)}`,
        );
      }
      if (job !== undefined && !startEntry.aborted) {
        // 进程起来了但握手没走完（initialize、session/new 失败等）：
        // 杀掉刚起的进程、收掉句柄和流量记录，不把半死的会话留在账上。
        if (session !== undefined) {
          session.closed = true;
          try {
            session.rpc?.close();
          } catch {
            // 连接可能还没建全。
          }
        }
        try {
          job.killParent();
        } catch {
          // 进程可能已经退了。
        }
        try {
          await job.dispose();
        } catch {
          // 收尾失败不能盖掉原始报错。
        }
        traffic.clearTraffic(sessionId);
      }
      throw error;
    } finally {
      starting.delete(sessionId);
      startEntry.finish?.(startEntry.result);
    }
  }

  /**
   * 同一会话里的轮次与还原按到达顺序排队；不同会话互不等待，
   * 一个成员停下等批准时，别的成员照样能接话。
   */
  function queueOnSession(session, job, failTitle = '成员出错了') {
    session.turns = session.turns
      .then(() => (session.closed ? undefined : job()))
      .catch((error) => {
        if (session.closed) {
          return;
        }
        if (deadSessions.has(session.sessionId)) {
          // 进程退出那一瞬已经报过就不再重复；没报过才在这里补一次失败播报。
          if (session.exitAttentionSent === true) {
            return;
          }
          session.exitAttentionSent = true;
          attention(
            session,
            'aborted',
            '成员已退出',
            `成员进程已退出，会话 ${session.sessionId} 已失效，请重新发一次。${errorReason(error)}`,
            false,
          );
          emitState(session);
          return;
        }
        attention(session, 'aborted', failTitle, errorReason(error), false);
        emitState(session);
      });
    return session.turns;
  }

  async function prompt(payload) {
    if (!canMove(memberOf(payload), payload)) {
      if (payload[REPLAY] !== true) queueWhilePaused(payload);
      return;
    }
    const session = await ensureSession(payload);
    if (session === null) return;
    if (session.conversationId === '' && typeof payload?.conversationId === 'string') {
      session.conversationId = payload.conversationId;
    }
    await applySessionScope(session, payload);
    const text = typeof payload?.text === 'string' ? payload.text : '';
    // 发起方判定是新对话时备好的第一条（带着规则和记忆）：交给成员的是它，记录和显示仍是原话。
    const firstText =
      typeof payload?.firstText === 'string' && payload.firstText !== '' ? payload.firstText : null;
    // 调用方记得这条会话以前到过第几轮（驱动重启后从 0 数），从它后面接着数，新一轮不跟旧的撞号。
    const after = typeof payload?.afterRound === 'number' ? payload.afterRound : 0;
    void queueOnSession(session, () => runTurn(session, text, after, firstText));
  }

  /** 一轮结束后按 stopReason 提醒；一个字没回、也没有 stopReason 的一轮按成员没回话处理。 */
  function finishTurn(session, stopReason) {
    if (stopReason === undefined || stopReason === null) {
      if (session.lastReply === '' && (session.roundActivity ?? 0) === 0) {
        attention(
          session,
          'aborted',
          '成员没回话',
          `第 ${session.round} 轮既没有回应也没有内容，按没回话处理。`,
          false,
        );
        return;
      }
      attention(session, 'completed', '成员已完成', `第 ${session.round} 轮完成。`, true);
      return;
    }
    if (stopReason === 'end_turn') {
      attention(session, 'completed', '成员已完成', `第 ${session.round} 轮完成。`, true);
      return;
    }
    if (stopReason === 'cancelled' && session.cancelRequested) {
      return;
    }
    const [title, body] = STOP_NOTICES[stopReason] ?? ['成员停下了', `停止原因：${stopReason}`];
    attention(session, 'aborted', title, body, false);
  }

  async function runTurn(session, text, after = 0, firstText = null) {
    const outgoing = firstText ?? text;
    // 上一轮的末句不能带到这一轮的完成帧：额度认法只认本轮成员最后一句。
    session.lastReply = '';
    session.lastReplyKind = '';
    // 本轮活动计数：工具、思考、计划这些没有文字的更新也算成员真做了事。
    session.roundActivity = 0;
    session.round = Math.max(session.round, after);
    session.round += 1;
    session.conversation.push({ role: 'user', text });
    session.cancelRequested = false;
    session.replying = true;
    // 静默预警：到点只提醒，不发 session/cancel、不结轮、不杀进程，等上级或用户显式取消。
    let idleTimer;
    // 等人批准时成员本来就不会有输出：挂卡期间停表，全部结清后从头再数。
    let idlePaused = false;
    const resetIdle = () => {
      clearTimeout(idleTimer);
      if (idlePaused || session.permissions.size > 0 || session.closed) {
        idleTimer = undefined;
        return;
      }
      idleTimer = setTimeout(() => {
        // 非破坏性提醒：每 30 分钟可重提一次；有新输出由 onActivity 重置计时。
        const minutes = Math.max(1, Math.round(idleTimeoutMs / 60000));
        emit(MEMBER_ATTENTION_EVENT, {
          type: MEMBER_ATTENTION_EVENT,
          pluginId: PLUGIN_ID,
          memberId: session.memberId,
          sessionId: session.sessionId,
          ...conversationOf(session),
          round: session.round,
          reason: 'idle_alert',
          kind: 'idle_alert',
          silentMs: idleTimeoutMs,
          title: `成员已静默 ${minutes} 分钟`,
          body: `成员已静默 ${minutes} 分钟未收到新进展，会话仍在运行，如需中止请手动停止。`,
          taskComplete: false,
        });
        resetIdle();
      }, idleTimeoutMs);
    };
    /** 登记审批卡：立刻停表；最后一张卡结清：重新计满时长。 */
    session.onIdlePause = (paused) => {
      idlePaused = paused;
      resetIdle();
    };
    session.onActivity = resetIdle;
    let result;
    try {
      resetIdle();
      result = await session.rpc.request(
        'session/prompt',
        { sessionId: session.acpSessionId, prompt: [{ type: 'text', text: outgoing }] },
        null,
      );
    } finally {
      clearTimeout(idleTimer);
      session.onActivity = undefined;
      session.onIdlePause = undefined;
      session.replying = false;
      settlePermissions(session, '这一轮已经结束，成员不再等这张卡');
    }
    finishTurn(session, asRecord(result)['stopReason']);
    emitState(session);
  }

  function existingSession(payload) {
    const requested =
      typeof payload?.sessionId === 'string' && payload.sessionId !== '' ? payload.sessionId : null;
    return requested === null ? active : (sessions.get(requested) ?? null);
  }

  /** 停止立刻生效，不排在正跑着的这一轮后面：先结清挂着的权限请求，再通知成员停下。 */
  function cancel(payload) {
    const session = existingSession(payload);
    if (session === null || session.closed) {
      return;
    }
    settlePermissions(session, '已停止这一轮');
    session.cancelRequested = true;
    session.rpc.notify('session/cancel', { sessionId: session.acpSessionId });
    attention(session, 'aborted', '成员已停下', '这一轮已请求停止。', false);
    emitState(session);
  }

  /** 不带编号关当前会话；带了编号只关那一个，认不出就不动当前会话，只记一条日志。 */
  async function close(payload) {
    const requested = payload?.sessionId;
    const named = requested !== undefined && requested !== null && requested !== '';
    const session = named
      ? ((typeof requested === 'string' ? sessions.get(requested) : undefined) ?? null)
      : active;
    if (session === null) {
      if (named) {
        log('warn', `关会话时收到不认识的会话编号「${String(requested)}」，当前会话没动`);
      }
      return;
    }
    session.closed = true;
    settlePermissions(session, '成员会话已关闭');
    try {
      session.rpc?.notify('session/close', { sessionId: session.acpSessionId });
    } catch {
      // stdout 已断时不需要再打招呼。
    }
    session.rpc?.close();
    await session.job.dispose();
    emitState(session, 'closed');
    traffic.clearTraffic(session.sessionId);
    sessions.delete(session.sessionId);
    failedStarts.delete(session.sessionId);
    pausedSessions.delete(session.sessionId);
    chooseActive();
  }

  async function handleNow(commandPayload) {
    const payload = asRecord(commandPayload);
    const op = String(payload['op'] ?? '');
    const moving = op === 'start' || op === 'prompt';
    if (moving) {
      const memberId = memberOf(payload);
      if (!canMove(memberId, payload)) {
        if (payload[REPLAY] !== true) queueWhilePaused({ ...payload, memberId, op });
        return;
      }
    }
    if (op === 'set-read-only') {
      const value = payload['value'] === true;
      // 退出只读不受暂停挡；只有恢复重放期间仍排队。打开只读遇暂停也排队。
      const shouldQueue =
        pauseState.resuming.size > 0 || (value && (pauseState.all || pauseState.members.size > 0));
      if (shouldQueue) {
        pauseState.pendingReadOnly = value;
        emitReadOnly({ pending: true });
        return;
      }
      await setReadOnly(value);
      return;
    }
    if (op === 'start') {
      await start(payload);
    } else if (op === 'prompt') {
      await prompt(payload);
    } else if (op === 'cancel') {
      await cancel(payload);
    } else if (op === 'close') {
      await close(payload);
    } else if (op === 'kill-parent') {
      const requested = typeof payload['sessionId'] === 'string' ? payload['sessionId'] : '';
      if (requested === '') return;
      const session = sessions.get(requested) ?? null;
      if (session === null) return;
      await killSession(session);
      return;
    } else if (op === 'mark-failed-start') {
      // 派活已把这件放回队里：这条会话号不许再被当成起来过，下次派活必须重新起。
      const requested = typeof payload['sessionId'] === 'string' ? payload['sessionId'] : '';
      if (requested !== '') {
        failedStarts.add(requested);
        // 旧条目还在账上就先结束它的进程，绝不留孤儿再起同号会话。
        const stale = sessions.get(requested);
        if (stale !== undefined) void killSession(stale, 'closed');
      }
      return;
    } else if (op === 'pause-all') {
      await pauseAll();
      return;
    } else if (op === 'pause-member') {
      await pauseMember(memberOf(payload));
      return;
    } else if (op === 'resume-all') {
      await resumePaused();
      return;
    } else if (op === 'resume-member') {
      await resumeMember(memberOf(payload));
      return;
    } else if (op === 'ping') {
      const session = active ?? {
        memberId: DEFAULT_MEMBER_ID,
        sessionId: 'idle',
        round: 0,
        conversation: [],
      };
      emitState(session, active !== null ? 'running' : 'idle');
      return;
    } else {
      throw new Error(`未知的 ACP 命令：${op}`);
    }
  }

  // 壳侧命令只保证事件已投递；三轮提示、启动与杀进程必须按到达顺序落地。
  // 提示只在这里排到「交给会话」为止，轮次本身在会话自己的队列里跑；停止不排队。
  let queue = Promise.resolve();
  /** 同一会话连发启动：进队之前就占好位，第二份直接等第一份，不排队再起一个进程。 */
  const startsInFlight = new Map();
  function startKeyOf(payload) {
    const memberId = memberOf(payload);
    const requested =
      typeof payload?.sessionId === 'string' && payload.sessionId !== '' ? payload.sessionId : null;
    return requested ?? `${memberId}@未命名`;
  }
  function handle(commandPayload) {
    const op = asRecord(commandPayload)['op'];
    if (
      op === 'cancel' ||
      op === 'kill-parent' ||
      op === 'pause-all' ||
      op === 'pause-member' ||
      op === 'resume-all' ||
      op === 'resume-member' ||
      op === 'set-read-only'
    ) {
      // 停止不排队：成员可能正在等问题，杀进程必须立刻落地。
      return Promise.resolve().then(() => handleNow(commandPayload));
    }
    if (op === 'start') {
      const key = startKeyOf(commandPayload);
      const inFlight = startsInFlight.get(key);
      if (inFlight !== undefined) return inFlight;
      const next = queue.then(() => handleNow(commandPayload));
      queue = next.catch(() => undefined);
      const settled = next.finally(() => {
        if (startsInFlight.get(key) === settled) startsInFlight.delete(key);
      });
      startsInFlight.set(key, settled);
      return settled;
    }
    const next = queue.then(() => handleNow(commandPayload));
    queue = next.catch(() => undefined);
    return next;
  }

  function apply(commandEvent = ACP_COMMAND_EVENT, intercept = null) {
    decisionDispose = ctx.on(APPROVAL_DECISION_EVENT, resolveDecision);
    // 会话彻底删掉：先停掉它下面在跑的成员（session/cancel 并结束进程），再删文件夹。
    sessionDeletedDispose = ctx.on(GROUPS_SESSION_DELETED_EVENT, (payload) => {
      void forgetDeletedSession(payload);
    });
    commandDispose = ctx.on(commandEvent, (payload) => {
      const record = asRecord(payload);
      // 插件自定义命令先分派；返回 true 表示已经处理完，不再进 ACP 命令队列。
      if (typeof intercept === 'function' && intercept(record) === true) {
        return;
      }
      // Marvis 没有 ACP，命令由 member-marvis 的调试端口驱动接走，避免两家同时响应。
      if (record['memberId'] === 'marvis') {
        return;
      }
      if (!isPluginCommandForTarget(record['type'], record, PLUGIN_ID)) {
        return;
      }
      void handle(record).catch((error) => {
        // cwd 已提示过才静默。失效会话若命令里写了成员号，得让用户看见「成员已退出」；
        // 没写成员号的老调用方自己拿着失败处理，不往群里瞎播报。
        if (
          error instanceof Error &&
          (error.cwdNotified === true ||
            (error.sessionUnavailable === true &&
              !(typeof record['memberId'] === 'string' && record['memberId'] !== '')))
        ) {
          return;
        }
        const memberId =
          typeof record['memberId'] === 'string' && record['memberId'] !== ''
            ? record['memberId']
            : DEFAULT_MEMBER_ID;
        const sessionId = typeof record['sessionId'] === 'string' ? record['sessionId'] : 'idle';
        const reason = (error instanceof Error ? error.message : String(error))
          .replace(/\s+/g, ' ')
          .trim();
        // 兜底接的是所有 ACP 命令，日志得写明是哪条命令失败，别一律叫「起会话失败」。
        const rawOp = typeof record['op'] === 'string' && record['op'] !== '' ? record['op'] : '';
        const commandName = rawOp === '' ? '未知命令' : rawOp;
        log(
          'warn',
          `ACP 命令失败（${commandName}）：成员 ${memberId}，会话 ${sessionId}：${reason}`,
        );
        emit(MEMBER_ATTENTION_EVENT, {
          type: MEMBER_ATTENTION_EVENT,
          pluginId: PLUGIN_ID,
          // 用命令里的真实成员号，帮手小组才能顺着它清掉该成员的「在回话」；命令里真没有才退回默认成员。
          memberId,
          sessionId,
          round: 0,
          // 写明是哪条命令失败、是不是起会话那一步：接收方只该把 start 失败当成「会话没起来」，
          // 中途切模型、取消这类命令报一次错不能把还在跑的会话后面的话全吞掉（t2116）。
          ...(rawOp === '' ? {} : { op: rawOp }),
          startFailed: rawOp === 'start',
          reason: 'aborted',
          title:
            error instanceof Error && error.sessionUnavailable === true
              ? '成员已退出'
              : 'ACP 命令失败',
          body: error instanceof Error ? error.message : String(error),
          taskComplete: false,
        });
      });
    });
  }

  async function dispose() {
    for (const timer of questionTimers) clearTimeout(timer);
    questionTimers.clear();
    stopListening(commandDispose);
    commandDispose = null;
    stopListening(decisionDispose);
    decisionDispose = null;
    stopListening(sessionDeletedDispose);
    sessionDeletedDispose = null;
    for (const session of [...sessions.values()]) {
      await close({ sessionId: session.sessionId });
    }
    // 还在起、还没入账的会话：插件要卸载了，不能把正在起的子进程留在后台。
    // 先置上叫停、杀掉已起的进程，再清掉登记；句柄的收尾交给 start 走到下一个检查点时做。
    for (const entry of [...starting.values()]) {
      entry.stopRequested = true;
      entry.aborted = true;
      entry.disposed = true;
      if (entry.job !== undefined) {
        try {
          entry.job.killParent();
        } catch {
          // 进程可能已经退了。
        }
        try {
          await entry.job.dispose();
        } catch {
          // 收尾失败也不能挡住卸载。
        }
      }
      starting.delete(entry.sessionId);
      entry.finish?.(entry.result);
    }
    overrideUnsupportedNotified.clear();
    failedStarts.clear();
    traffic.clearTraffic();
  }

  return {
    apply,
    dispose,
    handle,
    listTraffic: traffic.listTraffic,
    clearTraffic: traffic.clearTraffic,
  };
}
