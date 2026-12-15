// 风的命令行入口：读设置、建工具与智能体、逐行输出事件，跑完把会话写回。
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { hostname, tmpdir, userInfo } from 'node:os';
import { createConnection, type Socket } from 'node:net';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isContextOverflow } from '@earendil-works/pi-ai';
import {
  BASE_RUNTIME_ADDRESS_FILE_NAME,
  BASE_RUNTIME_DIR_NAME,
  cleanReportText,
  clientTaskMcpPipePath,
  ensureBasePipeAddress,
  FENG_MODEL_ENV,
  FENG_THINKING_LEVEL_ENV,
  MODEL_THINKING_LEVELS,
  TASK_MCP_PROTOCOL,
  closestThinkingLevel,
  normalizeThinkingLevel,
} from '@feng/contracts';
import { streamSimple } from '@earendil-works/pi-ai/compat';
import { FENG_HOME, getSessionsDir } from './config.ts';
import {
  createSessionWriter,
  prepareResumedMessages,
  readSession,
  sessionFile,
} from './session-store.ts';
import { Agent, collectProjectRules } from '@feng/agent-core';
import type {
  AgentMessage,
  AnyAgentTool,
  AnyApiModel,
  ProjectRules,
  StreamFn,
} from '@feng/agent-core';
import {
  classifyTurn,
  emptyReplyBackoffMs,
  hasAssistantOutput,
  planTurn,
  resetConsecutive,
  type TurnCounters,
} from './retry.ts';
import { decideSettle } from './empty-giveup.ts';
import {
  compactionThreshold,
  createCompactor,
  defaultCompactionSettings,
  isLengthEmptyReply,
  isLengthTruncatedReply,
  measureContextSize,
} from './compaction.ts';
import {
  INTENT_ONLY_NUDGE,
  INTENT_ONLY_NUDGE_LIMIT,
  isIntentOnlyReply,
  isUnfinishedReport,
} from './intent-guard.ts';
import {
  createRepeatEscalation,
  describeHit,
  EMPTY_FINAL_NUDGE,
  extractStatusLine,
  isRepeatInterrupt,
  REPEAT_NUDGE,
  repeatOfMessage,
  STATUS_LINE_NUDGE,
  ToolLoopTracker,
  withRepeatGuard,
  type RepeatHit,
} from './repeat-guard.ts';
import { DEFAULT_WATCHDOG_MS, withIdleWatchdog } from './watchdog.ts';
import { createRequestBudget, readRequestBudget } from './request-budget.ts';
import {
  allToolNames,
  createTool,
  createToolDefinition,
  ReadDedupCache,
  type ToolName,
  type ToolsOptions,
} from './tools/index.ts';
import type { CommandControl } from './tools/bash.ts';
import { wrapToolDefinition } from './tools/tool-definition-wrapper.ts';
import { createRunCodeToolDefinition } from './ptc/run-code.ts';
import {
  createQuickJsRuntime,
  DEFAULT_TOTAL_TIMEOUT_MS,
  DIRECT_NATIVE_CALL_MESSAGE,
  MAX_TIMEOUT_MS,
  resolveWorkMode,
  RUN_CODE_TOOL_NAME,
  type PtcRuntime,
  type WorkMode,
} from './ptc/index.ts';
import { renderLogo } from './logo.ts';
import { killTrackedDetachedChildren } from './utils/shell.ts';
import {
  loadMcpConfig,
  MAGPIE_MCP_FILE,
  MCP_CONFIG_FILE,
  MCP_SERVERS_ENV,
  parseMcpServersEnv,
  type McpClient,
  type McpClientOptions,
  type McpConfig,
  type McpServerConfig,
} from './mcp-client.ts';
import { loadMcpTools, MCP_TOOLS_ARG_PREFIX, selectMcpServers } from './mcp-tools.ts';
import { runSelfCheck } from './self-check.ts';
import {
  applyModelEnvironment,
  modelEnvironmentNotice,
  redactSecrets,
  redactSecretText,
  responseModelOf,
  type ModelEnvironment,
} from './model-env.ts';
import {
  digestOf,
  EMPTY_SYSTEM_PROMPT,
  loadSystemPrompt,
  withProjectRules,
  type LoadedSystemPrompt,
} from './system-prompt.ts';

const FENG_VERSION = (
  JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as {
    version: string;
  }
).version;

/**
 * pi-ai 建客户端时要求 apiKey 非空（openai-completions、anthropic-messages 都会抛
 * 「No API key for provider」），但 Ollama、LM Studio 这类本机免密服务不看这个头。
 * 外壳推来的免密启动用空环境变量表示，到交给 pi-ai 这一处才换成定名占位值；
 * 风自己设置里没填密钥仍照旧报错，不在这里兜底。
 */
export const KEYLESS_API_KEY = 'no-key';

/**
 * pi-ai 的 transformMessages 会丢掉「全空白思考 + 空签名」的块，convertMessages 又会把空签名
 * 降成普通文字。这里先把空签名换成占位值让块过关，写请求体前再由 onPayload 换回空串，
 * 线上发出的仍是原样的 thinking 块（内容和 signature 都不变）。
 */
const EMPTY_SIGNATURE_PLACEHOLDER = 'feng-empty-signature-placeholder';

function markEmptySignatureThinking(messages: AgentMessage[]): AgentMessage[] {
  return messages.map((message) => {
    if (message.role !== 'assistant' || !Array.isArray(message.content)) return message;
    return {
      ...message,
      content: message.content.map((block) =>
        block.type === 'thinking' && !block.thinkingSignature && block.thinking.trim() === ''
          ? { ...block, thinkingSignature: EMPTY_SIGNATURE_PLACEHOLDER }
          : block,
      ),
    };
  });
}

/** pi-ai 写出请求体前的最后一步：把占位签名换回空串，其余载荷不动。 */
function restoreEmptyThinkingSignatures(payload: unknown): unknown {
  if (typeof payload !== 'object' || payload === null) return undefined;
  const body = payload as { messages?: unknown };
  if (!Array.isArray(body.messages)) return undefined;
  let changed = false;
  for (const message of body.messages) {
    if (typeof message !== 'object' || message === null) continue;
    const record = message as { role?: unknown; content?: unknown };
    if (record.role !== 'assistant' || !Array.isArray(record.content)) continue;
    for (const block of record.content) {
      if (typeof block !== 'object' || block === null) continue;
      const part = block as Record<string, unknown>;
      if (part['type'] === 'thinking' && part['signature'] === EMPTY_SIGNATURE_PLACEHOLDER) {
        part['signature'] = '';
        changed = true;
      }
    }
  }
  return changed ? payload : undefined;
}

export interface Settings {
  模型: {
    服务: string;
    接口: string;
    地址: string;
    模型名: string;
    密钥: string;
    /** 模型上下文窗口。风不再拿它算压缩阈值（压缩交给上游）；缺这一项也不报错。 */
    上下文窗口?: number;
    单次最多输出: number;
    /** 风自己用哪一档思考；缺省或认不出按自动（不发思考参数）。 */
    思考程度?: string;
    /** 请求里写明允许联网，由模型或网关去搜；缺省按开，写 false 关掉。 */
    联网搜索?: boolean;
  };
  /** ptc / classic；不设时用 DEFAULT_WORK_MODE（验收后是 ptc）。 */
  模式?: WorkMode;
  工具: Record<string, boolean>;
  /** 一件活的请求上限：到「收尾提醒」催它收尾，到「停下」要它停手交回；缺了按 40 / 80。 */
  请求上限?: { 收尾提醒?: number; 停下?: number };
}

interface CliArgs {
  tools?: string;
  mode?: string;
  /** 接着做这段会话；会话文件不在就报错。 */
  session?: string;
  /** 用这个编号：有这段会话就接着做，没有就用这个编号新开。成员端用它，编号跟着群里的会话走。 */
  sessionId?: string;
  cwd?: string;
  /** 任务文字；写「-」就从标准输入读，长任务不受命令行长度限制，也不出现在进程列表里。 */
  task?: string;
  /** 挂到任务中心的那件编号：给了就开工标「在做」，收尾按回复里的状态交回或放回队里。 */
  taskId?: string;
  /** 以谁的名字在做这件；缺省「风」。 */
  who?: string;
  version?: boolean;
  /** 不调模型，只查风干活要的几样在不在（打包后的家、设置、运行时、依赖）。 */
  selfCheck?: boolean;
}

export interface CliDeps {
  settings?: Settings;
  streamFn?: StreamFn;
  /** 测试时可注入假运行时；不注入就用 quickjs 真运行时。 */
  ptcRuntime?: PtcRuntime;
  sessionsDir?: string;
  /** 新开会话时调一次拿系统提示词；续接会话不调（沿用会话开头那份）。不给就不发系统提示词。 */
  loadSystemPrompt?: () => LoadedSystemPrompt;
  /** 新开会话时读一次工作目录沿路的项目规则（AGENTS.md）；测试注入假规则，不给就照工作目录真读。 */
  readProjectRules?: (cwd: string) => ProjectRules;
  log?: (line: string) => void;
  timeoutMs?: number;
  setTimeoutFn?: typeof globalThis.setTimeout;
  clearTimeoutFn?: typeof globalThis.clearTimeout;
  /** 等 retry-after 时睡觉的函数；测试注入假的，免得真等几十秒。 */
  sleepFn?: (ms: number) => Promise<void>;
  /** 报平安的 30 秒计时器；测试里注入手动计时，不注入就用全局 setInterval。 */
  setIntervalFn?: typeof globalThis.setInterval;
  clearIntervalFn?: typeof globalThis.clearInterval;
  /** MCP 服务器配置；不给就不接 MCP，测试碰不到随包那份。main 读程序根目录的 MCP服务器.json。 */
  mcpConfig?: McpConfig;
  /** 调用方交来的服务器（派活经 FENG_MCP_SERVERS 交来），总是接上；和配置文件里的重名时用这份。 */
  extraMcpServers?: McpServerConfig[];
  /** 换掉真连接，测试里注入；不给就走官方 SDK 连端点。 */
  connectMcp?: (server: McpServerConfig, options: McpClientOptions) => Promise<McpClient>;
  /** 自检查哪个家；不给就是 FENG_HOME。 */
  home?: string;
  /** 启动时注入的模型环境变量；测试可显式传入，生产默认读 process.env。 */
  env?: ModelEnvironment;
  /** 任务中心的桥（照 plugins/dispatch/mcp/direct.mjs 的 createDirectBridge 形状）；测试注入假桥，不给就先连风的管道，连不上才直写任务库。 */
  taskBridge?: TaskBridge;
  /** 换掉连任务中心管道的实现，测试里注入；不给就按 FENG_MCP_PIPE 或本机管道名连，连不上就是风没开。 */
  connectTaskPipe?: (path: string, token?: string) => Promise<TaskPipeLink>;
  /** 地址文件过期时空令牌探已装版后台；注入了 connectTaskPipe 的测试自己管管道，不再探真后台。 */
  probeInstalledPipe?: () => Promise<TaskPipeLink | undefined>;
  /** 换掉「读基座地址、连不上就拉起」这段，测试里注入；不给就按数据文件夹自己找。 */
  ensureBase?: (
    dataRoot: string,
  ) => Promise<{ readonly address: { readonly token: string } } | null>;
  /** 换掉直写任务库的桥，测试里注入；不给就按 FENG_DATA_DIR 直写任务库。 */
  openDirectTaskBridge?: (dataDir: string) => Promise<TaskBridge | undefined>;
  /** 监听关停信号的对象；不给就用 process，测试里注入假的。 */
  signalSource?: SignalSource;
  /** 退出进程；不给就 process.exit。测试注入假的，免得把测试进程带走。 */
  exit?: (code: number) => void;
  /** 收到关停信号后等任务中心回话的上限；缺省 3 秒，测试里调小免得干等。 */
  shutdownTimeoutMs?: number;
  /** 退出前结束命令工具派生的后台子进程树；不给就用 utils/shell.ts 的 killTrackedDetachedChildren，测试注入假的。 */
  killDetachedChildren?: () => void;
  /** 跑一条 git 命令读工作目录改了什么；测试注入假的，不给就照工作目录真跑。 */
  gitRun?: (args: string[]) => Promise<string | undefined>;
  /** 自领改码件时备独立工作副本：返回副本路径；拿不到就照旧在原目录做。不给就经任务中心备。 */
  prepareWorkspace?: (
    taskId: string,
    task: Record<string, unknown>,
  ) => Promise<{ path?: string; cwd?: string; error?: string } | undefined>;
}

/** 跑一条 git 命令（工作目录由调用方带上）并读回输出；跑不了（没装 git、不是仓库）回 undefined，绝不拦任务。 */
type GitRunner = (args: string[]) => Promise<string | undefined>;

/** 空闲超时催促的次数用满、整件被停掉时放回队里的原因：回看会话记录能对上是哪一种中断。 */
const IDLE_TIMEOUT_REQUEUE_REASON = '空闲超时中断';

/** 监听关停信号的最小接口：process 满足它，测试里注入假的按需发信号。 */
export interface SignalSource {
  on(event: string, listener: () => void): unknown;
  off(event: string, listener: () => void): unknown;
}

/** 任务中心的桥：和 plugins/dispatch/mcp/direct.mjs 的 createDirectBridge 同形状，单测注入假桥。 */
export interface TaskBridge {
  sendCommand(command: unknown): Promise<unknown>;
  /** 自己开的那根管道跑完要关；注入的假桥没有这一步。 */
  close?(): void;
}

/** 连上的一根任务中心管道：照 plugins/dispatch/mcp/server.mjs 的 connectPipeBridge 写的客户端。 */
export interface TaskPipeLink {
  sendCommand(command: unknown): Promise<unknown>;
  close(): void;
  /** 管道已经断了（风重启、崩了）：下一条命令要先重连。老实现和测试里的假管道可以不给。 */
  isClosed?(): boolean;
}

function parseArgs(argv: string[]): CliArgs {
  const result: CliArgs = {};
  const positional: string[] = [];
  const valueFlags = new Set([
    '--tools',
    '--mode',
    '--session',
    '--session-id',
    '--cwd',
    '--task-id',
    '--who',
  ]);
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === undefined) continue;
    if (valueFlags.has(arg)) {
      const next = argv[++i];
      if (next === undefined || next.startsWith('--')) {
        throw new Error(`${arg} 需要一个值`);
      }
      if (arg === '--tools') result.tools = next;
      else if (arg === '--mode') result.mode = next;
      else if (arg === '--session') result.session = next;
      else if (arg === '--session-id') result.sessionId = next;
      else if (arg === '--task-id') result.taskId = next;
      else if (arg === '--who') result.who = next;
      else result.cwd = next;
    } else if (arg === '--version') {
      result.version = true;
    } else if (arg === '--self-check') {
      result.selfCheck = true;
    } else if (!arg.startsWith('--')) {
      positional.push(arg);
    }
  }
  const task = positional.at(-1);
  if (task !== undefined) result.task = task;
  return result;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** 上级经心跳回执下发的看门狗遥控指令。 */
interface WatchCommand {
  seq: number;
  action: 'stop_command' | 'stop_session' | 'continue' | 'retry_request';
  guidance: string;
  requeue?: boolean;
}

/** 一条任务中心命令的回执：ok/error 之外，领活带任务卡，备副本带副本路径，心跳带回遥控指令。 */
interface TaskCommandResult {
  ok: boolean;
  error: string;
  task?: Record<string, unknown>;
  path?: string;
  watchCommand?: WatchCommand;
}

/** 这一份回执是不是这次发的：请求编号对上才算，代号空的不算。 */
function receiptOf(value: unknown, requestId: string): TaskCommandResult | null {
  if (!isRecord(value) || requestId === '' || value['requestId'] !== requestId) return null;
  const task = isRecord(value['task']) ? value['task'] : undefined;
  const path =
    typeof value['path'] === 'string' && value['path'] !== '' ? value['path'] : undefined;
  const rawCommand = value['watchCommand'];
  const watchCommand =
    isRecord(rawCommand) &&
    Number.isFinite(rawCommand['seq']) &&
    typeof rawCommand['action'] === 'string'
      ? {
          seq: Number(rawCommand['seq']),
          action: rawCommand['action'] as WatchCommand['action'],
          guidance: typeof rawCommand['guidance'] === 'string' ? rawCommand['guidance'] : '',
          ...(typeof rawCommand['requeue'] === 'boolean' ? { requeue: rawCommand['requeue'] } : {}),
        }
      : undefined;
  const extra = {
    ...(task === undefined ? {} : { task }),
    ...(path === undefined ? {} : { path }),
    ...(watchCommand === undefined ? {} : { watchCommand }),
  };
  if (value['ok'] === true) return { ok: true, error: '', ...extra };
  const error = value['error'];
  return {
    ok: false,
    error: typeof error === 'string' && error !== '' ? error : '任务中心没接这个动作',
    ...extra,
  };
}

/**
 * 任务中心回执里这一件的结果：和在线 task-board 的 centerCommand 同一形状，认不出就当没回。
 * 管道和外壳回的都是「此刻最新的那一份状态」，别的命令（界面的只读查询、另一个成员的动作）
 * 随时会把 lastResult 换成自己那条：只认请求编号对得上的那一份（先翻 results 分槽，再看 lastResult），
 * 认不到宁可当没回，也绝不把别人的成功或失败当成自己的。
 */
function centerResultOf(reply: unknown, requestId: string): TaskCommandResult {
  const states = isRecord(reply) ? reply['states'] : undefined;
  const board = isRecord(states) ? states['task-board/state'] : undefined;
  const state = isRecord(board) ? board['state'] : undefined;
  const center = isRecord(state) ? state['center'] : undefined;
  const slots = isRecord(center) && isRecord(center['results']) ? center['results'] : undefined;
  const candidates = [
    slots === undefined ? undefined : slots[requestId],
    isRecord(center) ? center['lastResult'] : undefined,
  ];
  for (const candidate of candidates) {
    const found = receiptOf(candidate, requestId);
    if (found !== null) return found;
  }
  return { ok: false, error: '任务中心没回这件的结果' };
}

/**
 * 备副本命令的回执里有没有副本路径：新链路是派活插件发在 dispatch/state 的 workspacePrepared，
 * 直写桥把回执放在 task-board/state.center（形状同 centerResultOf），两处都认。
 */
function workspacePathOf(reply: unknown, requestId: string): string | undefined {
  const states = isRecord(reply) ? reply['states'] : undefined;
  const dispatchState = isRecord(states) ? states['dispatch/state'] : undefined;
  const state = isRecord(dispatchState) ? dispatchState['state'] : undefined;
  const prepared = isRecord(state) ? state['workspacePrepared'] : undefined;
  if (isRecord(prepared) && prepared['requestId'] === requestId) {
    const path = prepared['path'];
    if (typeof path === 'string' && path !== '') return path;
  }
  const result = centerResultOf(reply, requestId);
  if (result.ok && result.path !== undefined) return result.path;
  return undefined;
}

/** 报平安间隔：照方案每 30 秒一次，跟模型轮次、工具执行都无关。 */
const HEARTBEAT_INTERVAL_MS = 30_000;
/** 连续发不出去时的退避：按第几次失败取 30/60/120 秒，成功一次就回到常态 30 秒。 */
const HEARTBEAT_BACKOFF_MS = [30_000, 60_000, 120_000] as const;
/** 开工那条命令任务库忙着没办成时重发几次、每次隔多久：写盘撞一下不该让这一轮白开。 */
const START_ATTEMPTS = 3;
const START_RETRY_MS = 400;
/** 备工作副本是异步的：回执没到就按同一请求号重发几次，副本建好后再发就能读到回执。 */
const WORKSPACE_PREPARE_ATTEMPTS = 8;
const WORKSPACE_PREPARE_RETRY_MS = 500;
/** 收尾命令（交回、报卡住、放回）没回话或任务库忙时，第几次重发前等多久；用完还不成就照旧落到「会话中断」。 */
/** 模型额度用完、连不上模型、限流等满次数时写进卡住原因的话：类别加原始报错前 300 字。 */
export function modelGiveUpReason(
  kind: 'quota-exhausted' | 'unreachable' | 'rate-limited',
  error: string,
): string {
  const head =
    kind === 'quota-exhausted'
      ? '模型额度用完'
      : kind === 'unreachable'
        ? '连不上模型'
        : '模型一直限流或服务端出错';
  const text = error.trim().slice(0, 300);
  return `${head}：${text === '' ? '上游没给报错原文' : text}`;
}

const SETTLE_RETRY_DELAYS_MS = [5_000, 15_000, 45_000] as const;
/** 这些失败是「任务库这会儿忙」，不是「这件领不到」：等半拍重发同一件事。 */
const TRANSIENT_TASK_ERRORS = ['别处刚改过这件', '任务没存进任务库'] as const;

/** 这条失败要不要过一会儿重发同一件事。 */
function transientTaskError(error: string): boolean {
  return TRANSIENT_TASK_ERRORS.some((fragment) => error.includes(fragment));
}
/** 请求发出后、第一个流事件前：上游还没回话。 */
const WAITING_DOING = '等模型回话';
/** 收到思考增量：模型正在想。 */
const REASONING_DOING = '模型在想';
/** 收到正文或工具调用增量：模型正在写回复。 */
const WRITING_DOING = '在写回复';
/**
 * 工具参数里的超时换成毫秒：timeout 按秒算，timeoutMs 按毫秒算。
 * run_code 报的是整段程序的预算：程序里每个子调用都写了自己的时限，连着跑好几个（重试循环、读改测接着来）
 * 就把它们加起来，最少按默认 10 分钟、最多按任务中心认的 30 分钟报。只按最长的那个子调用报，
 * 一段跑二十多分钟的重试循环还在正常跑就被看门狗判失联（12-04 t1149）。
 */
function doingTimeoutMsOf(toolName: string, args: unknown): number | undefined {
  if (isRecord(args)) {
    const seconds = args['timeout'];
    if (typeof seconds === 'number' && Number.isFinite(seconds) && seconds > 0) {
      return seconds * 1000;
    }
    const millis = args['timeoutMs'];
    if (typeof millis === 'number' && Number.isFinite(millis) && millis > 0) return millis;
  }
  if (toolName !== RUN_CODE_TOOL_NAME) return undefined;
  return Math.min(Math.max(DEFAULT_TOTAL_TIMEOUT_MS, sumSubcallTimeoutMsOf(args)), MAX_TIMEOUT_MS);
}

/**
 * 整段程序里各子调用声明的时限之和：`timeout: 1800`（秒）和 `timeoutMs: 900000`（毫秒）都认。
 * 循环里同一个子调用写一次、跑好几遍的，正文里只算一遍，剩下的由 30 分钟封顶兜住；
 * 跑着时每个子调用跑完都续报一次 doing，任务中心看心跳还在就不按开头那一次的窗口判失联。
 */
function sumSubcallTimeoutMsOf(args: unknown): number {
  const code = isRecord(args) ? args['code'] : undefined;
  if (typeof code !== 'string' || code === '') return 0;
  let total = 0;
  for (const match of code.matchAll(/\btimeout(Ms)?\s*:\s*(\d+(?:\.\d+)?)/g)) {
    const value = Number(match[2]);
    if (!Number.isFinite(value) || value <= 0) continue;
    total += match[1] === undefined ? value * 1000 : value;
  }
  return total;
}

/** doing：工具名加参数前 60 字；参数压成一行 JSON，非对象就直接用原文。 */
function doingTextOf(toolName: string, args: unknown): string {
  let text: string;
  if (typeof args === 'string') text = args;
  else {
    try {
      text = JSON.stringify(args ?? {});
    } catch {
      text = String(args);
    }
  }
  return `${toolName} ${text.slice(0, 60)}`.trim();
}

/** 等风回一条任务中心命令的上限：风开着时管道就在本机，超时说明风没理，当连不上处理。 */
const TASK_PIPE_TIMEOUT_MS = 30_000;
/** 基座地址文件过期时探已装版后台：两秒内有人答只读 state 才算后台在跑（和直写桥同一个判法）。 */
const BARE_PIPE_PROBE_TIMEOUT_MS = 2_000;

/** 风应用不认这条任务动作时回的这一句（版本旧）：只停用这一个动作，别的动作照发。 */
const TASK_ACTION_REFUSED = '不是允许的任务中心命令';
/** 停用之后这个动作再发一律回这一句；交回类动作被拒时按卡住、放回的老兜底走。 */
const TASK_ACTION_DISABLED_ERROR = '风应用不认这个动作';
/** 交回、卡住、放回全被风应用拒了：这件的结果只留在会话记录里。 */
const TASK_SETTLE_ONLY_IN_SESSION = '任务中心不收交回，交回只在会话记录里';

/** 这条回执是「风应用不认这个动作、命令根本没发出去」，不是任务中心收了却不收。 */
function isTaskActionRefused(reply: { ok: boolean; error: string }): boolean {
  return !reply.ok && reply.error === TASK_ACTION_DISABLED_ERROR;
}

/** 这件已不归本会话时记的那一行用它开头。 */
const TASK_NOT_OURS_PREFIX = '这件已不归本会话：';
/**
 * 心跳被拒的原因是不是「这件已经归别人或已经结束」：任务中心 claimedBy 的两种回话——
 * 「这件现在是「已完成／已取消／排队中……」，不在做」和「找不到任务 xxx」（手上没有在做的任务同属这一种）。
 * 命中就停模型请求、收尾不再交回；别的拒绝（风应用不认这个动作、这件是别的会话在做、代际号对不上）只停心跳。
 */
function isTaskNoLongerOurs(error: string): boolean {
  return (
    error.startsWith('找不到任务') || error === '你手上没有在做的任务' || error.includes('，不在做')
  );
}

/** 收到关停信号后等任务中心回话的上限：发完就退，桥卡住也最多等这么久。 */
const DEFAULT_SHUTDOWN_TIMEOUT_MS = 3_000;

/** 被关掉时放回队里写的原因：按信号写，下一个领到的人从任务卡里看得到这一轮是被关掉才断的。 */
const SHUTDOWN_REQUEUE_REASONS: Readonly<Record<string, string>> = {
  SIGINT: '命令行被关掉，放回队里',
  SIGTERM: '命令行被关掉，放回队里',
  SIGHUP: '终端窗口被关',
  SIGBREAK: '被 Ctrl+Break 中断',
};

/** 关停信号对应的退出码：和系统惯例一致，Ctrl+C 是 130，SIGTERM 是 143，SIGHUP 是 129，SIGBREAK 是 149。 */
const SHUTDOWN_SIGNAL_CODES: Readonly<Record<string, number>> = {
  SIGINT: 130,
  SIGTERM: 143,
  SIGHUP: 129,
  SIGBREAK: 149,
};

/**
 * 连哪条管道：FENG_MCP_PIPE 最优先，其次是基座写在地址文件里的实际管道，
 * 都没有才按主机、用户和数据文件夹算。没设 FENG_DATA_DIR 时也能连上正在跑的风。
 */
async function taskPipePath(): Promise<string> {
  const identity = `${hostname()}\\${userInfo().username}`;
  const dataRoot = (process.env['FENG_DATA_DIR'] ?? '').trim();
  return await clientTaskMcpPipePath(
    process.env['FENG_MCP_PIPE'],
    identity,
    dataRoot === '' ? undefined : dataRoot,
  );
}

/**
 * 连任务中心管道：和 plugins/dispatch/mcp/server.mjs 的 connectPipeBridge 同一套协议
 * （TASK_MCP_PROTOCOL、一行一个 JSON、回包按 id 配）。风没开就连不上，直接抛，由调用方退回直写。
 */
async function connectTaskPipeLink(path: string, token = ''): Promise<TaskPipeLink> {
  const socket: Socket = createConnection(path);
  await new Promise<void>((resolveReady, rejectReady) => {
    socket.once('connect', () => resolveReady());
    socket.once('error', (error) => rejectReady(error));
  });
  socket.setEncoding('utf8');
  let sequence = 0;
  let buffer = '';
  const pending = new Map<
    string,
    {
      resolve: (value: unknown) => void;
      reject: (error: Error) => void;
      timer: ReturnType<typeof setTimeout>;
    }
  >();
  /** 管道一断，等着的几条命令当场报错，不留着干等超时。 */
  const rejectAll = (error: Error) => {
    for (const waiter of pending.values()) {
      clearTimeout(waiter.timer);
      waiter.reject(error);
    }
    pending.clear();
  };
  socket.on('data', (chunk: string) => {
    buffer += chunk;
    const lines = buffer.split('\n');
    buffer = lines.pop() ?? '';
    for (const line of lines) {
      if (line.trim() === '') continue;
      let message: unknown;
      try {
        message = JSON.parse(line);
      } catch {
        continue;
      }
      if (!isRecord(message) || message['protocol'] !== TASK_MCP_PROTOCOL) continue;
      const id = typeof message['id'] === 'string' ? message['id'] : '';
      const waiter = pending.get(id);
      if (waiter === undefined) continue;
      pending.delete(id);
      clearTimeout(waiter.timer);
      if (message['ok'] === true) waiter.resolve(message['result']);
      else
        waiter.reject(
          new Error(
            typeof message['error'] === 'string' && message['error'] !== ''
              ? message['error']
              : '任务中心命令失败',
          ),
        );
    }
  });
  let closed = false;
  socket.on('error', () => undefined);
  socket.on('close', () => {
    closed = true;
    rejectAll(new Error(PIPE_GONE_ERROR));
  });
  async function send(command: unknown) {
    // 管道已断（风重启过）：当场报错交给调用方重连，别往断了的管道里写、再干等满超时。
    if (closed) throw new Error(PIPE_GONE_ERROR);
    const requestId = `pipe-${(sequence += 1)}`;
    return await new Promise<unknown>((resolveCommand, rejectCommand) => {
      const timer = setTimeout(() => {
        pending.delete(requestId);
        rejectCommand(
          new Error(`风没回这条任务中心命令（等了 ${Math.round(TASK_PIPE_TIMEOUT_MS / 1000)} 秒）`),
        );
      }, TASK_PIPE_TIMEOUT_MS);
      pending.set(requestId, { resolve: resolveCommand, reject: rejectCommand, timer });
      socket.write(
        `${JSON.stringify({ protocol: TASK_MCP_PROTOCOL, token, id: requestId, command })}\n`,
      );
    });
  }
  return {
    sendCommand: (command: unknown) =>
      send({ ...(isRecord(command) ? command : {}), type: 'plugin:event' }),
    close: () => {
      rejectAll(new Error('任务中心管道已关闭'));
      socket.end();
    },
    isClosed: () => closed,
  };
}

/** 管道断了时等着的命令报这一句；重连判断也认它。 */
const PIPE_GONE_ERROR = '风关了，管道断了';

/** 命令失败的原因是不是「管道断了或风没回话」：是就下一条命令先重连。 */
function pipeLooksGone(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return message.includes(PIPE_GONE_ERROR) || message.includes('风没回这条任务中心命令');
}

/**
 * 会重连的任务中心桥：风重启（换版、崩了再起）后原来那根管道就断了，
 * 之后每条命令都等满超时，交回全丢（2026-12-09 换版后 t1815 做完的交回一直没交上，任务挂在「进行中」）。
 * 管道断了、或上一条命令没回话，下一条命令先按地址文件重连再发；重连不上就照旧用原来那根，命令失败交给调用方重试。
 */
export function reconnectingTaskBridge(
  first: TaskPipeLink,
  reconnect: () => Promise<TaskPipeLink | undefined>,
): TaskBridge {
  let current = first;
  let stale = false;
  return {
    async sendCommand(command: unknown) {
      if (stale || current.isClosed?.() === true) {
        let next: TaskPipeLink | undefined;
        try {
          next = await reconnect();
        } catch {
          next = undefined;
        }
        if (next !== undefined) {
          try {
            current.close();
          } catch {
            // 旧管道已经断了，关不掉也无妨。
          }
          current = next;
          stale = false;
        }
      }
      try {
        return await current.sendCommand(command);
      } catch (error) {
        if (pipeLooksGone(error)) stale = true;
        throw error;
      }
    },
    close: () => current.close(),
  };
}

/**
 * 基座地址文件过期（pid 死了、令牌旧了）时，已装版后台还在默认管道上听着：
 * 复用 plugins/dispatch/mcp/server.mjs 的 connectPipeBridge（3b7b656 那条路）按默认路径、空令牌连一次，
 * 发只读 state 探通；两秒内有人答就把这条连接当任务中心的桥，没人答就返回 undefined，由调用方照旧试令牌或直写。
 */
async function connectInstalledBackendPipe(): Promise<TaskPipeLink | undefined> {
  const { connectPipeBridge } = await import('../../../plugins/dispatch/mcp/server.mjs');
  let link: TaskPipeLink | undefined;
  let keep = false;
  let settled = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<undefined>((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error('探任务中心管道超时')), BARE_PIPE_PROBE_TIMEOUT_MS);
  });
  try {
    const answer = (async () => {
      const open = await connectPipeBridge(undefined, null, '');
      // 超时先到、连接才建好：当场关掉，别留一条挂着探通命令的管道。
      if (settled) {
        open.close();
        return undefined;
      }
      link = open;
      await open.sendCommand({
        pluginId: 'task-board',
        event: 'task-board/command',
        payload: { op: 'state' },
      });
      return open;
    })();
    const found = await Promise.race([answer, deadline]);
    if (found !== undefined) {
      keep = true;
      return found;
    }
    return undefined;
  } catch {
    return undefined;
  } finally {
    settled = true;
    if (timer !== undefined) clearTimeout(timer);
    if (!keep) link?.close();
  }
}

/** 直写任务库的桥：照 plugins/dispatch/mcp/direct.mjs 的 createDirectBridge，写的是同一个任务库。 */
async function openDirectTaskBridge(dataDir: string): Promise<TaskBridge | undefined> {
  const { createDirectBridge } = await import('../../../plugins/dispatch/mcp/direct.mjs');
  return createDirectBridge({ dataDir });
}

/** 从数据文件夹的「运行/基座地址.json」读管道令牌；读不到就是空串（老版窗口开的管道不验令牌）。 */
function readPipeTokenFromAddressFile(dataDir: string): string {
  try {
    const address = JSON.parse(
      readFileSync(join(dataDir, BASE_RUNTIME_DIR_NAME, BASE_RUNTIME_ADDRESS_FILE_NAME), 'utf8'),
    ) as Record<string, unknown>;
    return typeof address['token'] === 'string' ? address['token'] : '';
  } catch {
    return '';
  }
}

/**
 * 直写桥专用外壳：直写被拒常常是后台在探测和落库之间起来了（t2052/t2058 就是这样），
 * 这时当场重读地址文件的令牌、经管道重发这条命令；连上就一直用管道，不再直写。
 * 管道断了走 reconnectingTaskBridge 原有的重连；重连不上（风又关了）才退回直写。
 */
function directWithPipeFallback(
  direct: TaskBridge,
  dataDir: string,
  connectPipe: (token: string) => Promise<TaskPipeLink | undefined>,
): TaskBridge {
  let current: TaskBridge = direct;
  let closed = false;
  return {
    async sendCommand(command: unknown) {
      try {
        return await current.sendCommand(command);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        if (!message.includes('风后台在跑，改任务中心走管道') || closed) throw error;
        // 直写桥本身不用关；管道这一路交给 reconnectingTaskBridge 管断线重连。
        let link: TaskPipeLink | undefined;
        try {
          link = await connectPipe(dataDir === '' ? '' : readPipeTokenFromAddressFile(dataDir));
        } catch {
          link = undefined;
        }
        if (link === undefined) throw error;
        current = reconnectingTaskBridge(link, () =>
          connectPipe(dataDir === '' ? '' : readPipeTokenFromAddressFile(dataDir)),
        );
        return await current.sendCommand(command);
      }
    },
    close() {
      // 换成管道后风又关了：再退回直写，后面的命令仍可离线交到任务库。
      if (current === direct) {
        closed = true;
      } else {
        try {
          current.close?.();
        } catch {
          // 管道已经断了，关不掉也无妨。
        }
        current = direct;
      }
    },
  };
}

/**
 * 任务中心的桥：风开着就先连它暴露的管道，同一条 task-board/command 经管道发给风的内存任务中心
 * （直写会被风下一次保存盖掉，直写只在风没开时成立）；连不上管道（风没开）才直写任务库。
 * 数据文件夹取 FENG_DATA_DIR；没给管道又没数据文件夹就不挂任务中心，打一行提示照常干活。
 */
async function openTaskBridge(
  dataDir: string | undefined,
  log: (line: string) => void,
  deps: Pick<
    CliDeps,
    'connectTaskPipe' | 'openDirectTaskBridge' | 'ensureBase' | 'probeInstalledPipe'
  >,
): Promise<TaskBridge | undefined> {
  const dir = (dataDir ?? '').trim();
  let token = '';
  let baseAlive = false;
  if (dir !== '' && deps.ensureBase !== undefined) {
    try {
      const access = await deps.ensureBase(dir);
      baseAlive = access !== null;
      token = access?.address.token ?? '';
    } catch {
      // 地址读不到、基座没拉起来都当没有令牌；下面连不上管道就退回直写。
    }
  }
  // FENG_NO_AUTOSTART=1 时 ensureBase 不会拉起基座、直接返回 null；但后台在跑时地址文件里有令牌，
  // 自己读出来带上，免得空令牌连管道被拒、退回直写又被「风后台在跑，改任务中心走管道」拒。
  if (token === '' && dir !== '') {
    token = readPipeTokenFromAddressFile(dir);
  }
  // 地址文件过期（pid 死了）时文件里的令牌是开发版留下的旧值，拿它连上也会被后台拒：
  // 先按 3b7b656 的判法空令牌探一次默认管道，有人应答就说明已装版后台还在跑，这条连接直接用来发命令；
  // 没人应答才照原来的令牌试连、连不上再直写。
  if (!baseAlive && token !== '' && dir !== '') {
    const installed = await (deps.probeInstalledPipe ?? connectInstalledBackendPipe)();
    if (installed !== undefined) {
      return {
        sendCommand: (command: unknown) => installed.sendCommand(command),
        close: () => installed.close(),
      };
    }
  }
  // 先试管道：连得上就经管道发，这条判断就是「风开没开」。
  // 照 派满风.cjs 的 connectOnce：令牌不对连不上就再不带令牌试一次（老版窗口的管道不验令牌）；
  // 两次都连不上才算风没开，退回直写任务库。
  // 重连只重读地址文件里的令牌和管道，不拉起基座：换版时启动器正在换程序文件夹，成员这边再拉一个会撞上。
  const connectPipe = async (pipeToken: string): Promise<TaskPipeLink | undefined> => {
    for (const attempt of pipeToken === '' ? [''] : [pipeToken, '']) {
      try {
        return await (deps.connectTaskPipe ?? connectTaskPipeLink)(await taskPipePath(), attempt);
      } catch {
        // 这次没连上：换下一种令牌再试。
      }
    }
    return undefined;
  };
  const pipe = await connectPipe(token);
  if (pipe !== undefined) {
    return reconnectingTaskBridge(pipe, () =>
      connectPipe(dir === '' ? token : readPipeTokenFromAddressFile(dir) || token),
    );
  }
  if (dir === '') {
    log('没有 FENG_DATA_DIR：这次不挂任务中心，照常干活');
    return undefined;
  }
  const direct = await (deps.openDirectTaskBridge ?? openDirectTaskBridge)(dir);
  if (direct === undefined) return undefined;
  // 令牌每次都从地址文件重读：开工时文件里的令牌可能已经过期，风后来开了会写入新令牌。
  return directWithPipeFallback(direct, dir, connectPipe);
}

/** 最后一条助手回复的正文；还没说过话就是空。 */
function lastAssistantText(messages: AgentMessage[]): string {
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const item = messages[i];
    if (item?.role === 'assistant') return assistantText(item);
  }
  return '';
}

/** --session-id 能用的编号：会话文件以它命名，只收文件名里不会出事的字。 */
const SESSION_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/u;

/** Magpie 会话保持认的出站头；OpenAI 兼容接口另用 body 里的 prompt_cache_key 做缓存键。 */
const SESSION_AFFINITY_HEADERS = ['x-session-affinity', 'X-Magpie-Session'] as const;
const OPENAI_COMPATIBLE_APIS: ReadonlySet<string> = new Set([
  'openai-completions',
  'openai-responses',
  'azure-openai-responses',
  'openai-codex-responses',
]);

/**
 * 请求里写明「允许联网」：OpenAI 兼容接口带 web_search_options。风自己不带联网工具，
 * 会自己搜的模型照它的搜，经网关转、自己不搜的由网关代搜（Magpie 设成「magpie 代搜」时）。
 */
export function withWebSearch(base: StreamFn, enabled: boolean): StreamFn {
  if (!enabled) return base;
  return (model, context, options) =>
    base(
      model,
      context,
      OPENAI_COMPATIBLE_APIS.has(model.api)
        ? { ...options, samplingParams: { ...options?.samplingParams, web_search_options: {} } }
        : options,
    );
}

/** 每个请求都显式带会话标识；续会话时 sessionId 不变，头的值也就不变。 */
function withSessionAffinity(base: StreamFn, sessionId: string): StreamFn {
  return (model, context, options) => {
    const next = {
      ...options,
      sessionId,
      headers: {
        ...options?.headers,
        ...Object.fromEntries(SESSION_AFFINITY_HEADERS.map((name) => [name, sessionId])),
      },
    };
    if (OPENAI_COMPATIBLE_APIS.has(model.api)) {
      next.samplingParams = { ...next.samplingParams, prompt_cache_key: sessionId };
    }
    return base(model, context, next);
  };
}

/** 这条回复用了多少输出 token（没有用量记 0）。 */
function outputTokensOf(message: AgentMessage | undefined): number {
  const usage = (message as { usage?: { output?: number } } | undefined)?.usage;
  return usage?.output ?? 0;
}

/** 收尾催写中文报告的文案；同一个任务只追加一次。 */
const REPORT_NUDGE = '没做完不写状态行，直接调工具接着做，做完再交回。';

/** 没写状态行最多催几次，催满就照常收尾记卡住。 */
const STATUS_LINE_NUDGE_LIMIT = 2;

/** 上游回 429/5xx 时交给 pi 按 retry-after 退避重试几次，不再立刻原样重发白烧额度。 */
export const MODEL_MAX_RETRIES = 2;
/** 单次等待上限：上游要等更久就直接报错，按现在的卡住流程交回。 */
export const MODEL_MAX_RETRY_DELAY_MS = 60_000;

/** 工具调用写成正文时的追问文案；同一轮最多追问两次。 */
const TEXT_TOOL_CALL_NUDGE = '工具调用写成了正文，没有执行，请直接调用工具。';

/** 追问次数上限：追问满两次还写成正文就照常收尾，别一直空转。 */
const TEXT_TOOL_CALL_NUDGE_LIMIT = 2;

/** 正文里的工具调用写法：[call name=…] 与 <invoke …>（有的模型照着历史学成了纯文字）。 */
const TEXT_TOOL_CALL_PATTERN = /\[call\s+name\s*=|<invoke\b/i;
// 超长报错压完早期轮次后用它续话：压缩结果以用户消息结尾（assistant 结尾没法 continue），
// 同时这条消息也把「已压成摘要」的事实告诉模型，让它接着干而不是从头重来。
const OVERFLOW_CONTINUE =
  '刚才的请求因上下文超长被上游驳回，已把早期轮次压成摘要。继续完成前面的任务。';

/** 英文打草稿的开头，不分大小写；命中就当作还没交正式报告。 */
const DRAFT_REPLY_PREFIX = /^\s*(?:we\s+need|i\s+need|let\s+me|need)\b/i;

/** 英文只说下一步打算的开头，不分大小写；交给催动手那支，别当成正式报告催。 */
const ENGLISH_PLAN_OPENERS = /^\s*(?:now|let\s+me|let's|i'll|i\s+will|next|we'll)\b/i;

/** 取助手消息里的正文（只算 text 块，不含 thinking 与工具调用）。 */
function assistantText(message: AgentMessage): string {
  const content = (message as { content?: unknown }).content;
  if (!Array.isArray(content)) return '';
  const parts: string[] = [];
  for (const part of content as unknown[]) {
    if (typeof part !== 'object' || part === null) continue;
    const record = part as Record<string, unknown>;
    if (record['type'] === 'text' && typeof record['text'] === 'string') parts.push(record['text']);
  }
  return cleanReportText(parts.join('\n'));
}

/** 对外输出用的助手消息副本：只剥 text 块里的思考，独立 thinking 块原样保留。 */
function cleanAssistantMessage(message: AgentMessage): AgentMessage {
  if (message.role !== 'assistant') return message;
  const content = (message as { content?: unknown }).content;
  if (!Array.isArray(content)) return message;
  return {
    ...message,
    content: content.map((part: unknown) => {
      if (typeof part !== 'object' || part === null) return part;
      const record = part as Record<string, unknown>;
      if (record['type'] !== 'text' || typeof record['text'] !== 'string') return part;
      return { ...record, text: cleanReportText(record['text']) };
    }),
  } as AgentMessage;
}

/** 这轮没真调工具、正文里却写着工具调用：模型把调用写成了正文，上游不会执行它。 */
function hasTextToolCall(body: string): boolean {
  return body.length > 0 && TEXT_TOOL_CALL_PATTERN.test(body);
}

/** 这条助手消息里有没有真调工具：请求预算的催促只在调工具的轮次插，报告类催促只管没调工具的轮次。 */
function hasToolCall(message: AgentMessage): boolean {
  const content = (message as { content?: unknown }).content;
  if (!Array.isArray(content)) return false;
  return (content as unknown[]).some(
    (part) =>
      typeof part === 'object' && part !== null && (part as { type?: unknown }).type === 'toolCall',
  );
}

/** Loomy（讯飞）把超长压成一句通用 400，报文里没有 token 数字，pi-ai 的关键词表认不出来。 */
function isLoomyGenericBadRequest(message: AgentMessage | undefined): boolean {
  if (message?.role !== 'assistant' || message.stopReason !== 'error') return false;
  const text = message.errorMessage?.toLowerCase() ?? '';
  return (
    text.includes('loomy') &&
    text.includes('invalid_request_error') &&
    text.includes('请求有误，请重试')
  );
}

/**
 * 上游明确回「上下文超长」时的报错原文；不是这类错误返回 undefined。
 * 常规报文交给 pi-ai 的 isContextOverflow；Loomy 的通用 400 另按实际发出的上下文判断：
 * 只有这次请求确实超过压缩阈值才当超长压一次，普通格式错误仍按原报错处理，不误压。
 */
function overflowErrorOf(
  message: AgentMessage | undefined,
  contextMessages: AgentMessage[] = [],
  threshold = Number.POSITIVE_INFINITY,
): string | undefined {
  if (message?.role !== 'assistant') return undefined;
  if (message.stopReason !== 'error') return undefined;
  const errorMessage = message.errorMessage;
  if (!errorMessage || errorMessage.length === 0) return undefined;
  if (isContextOverflow(message)) return errorMessage;
  if (!isLoomyGenericBadRequest(message)) return undefined;
  const withoutFailure =
    contextMessages.at(-1) === message ? contextMessages.slice(0, -1) : contextMessages;
  return measureContextSize(withoutFailure).tokens >= threshold ? errorMessage : undefined;
}

/** 先去掉不算文字的部分：代码块、行内代码、带斜杠或反斜杠的路径，它们本来就是英文。 */
function proseOf(body: string): string {
  return body
    .replace(/```[\s\S]*?(?:```|$)/g, ' ')
    .replace(/`[^`\n]*`/g, ' ')
    .split(/[\s，。；：、（）！？「」『』《》“”‘’`|]+/)
    .filter((token) => !/[/\x5c]/.test(token)) // \x5c 是反斜杠
    .join(' ');
}

/** 英文单词数：只数纯字母的词；带点、下划线、横线、数字的是文件名、标识符或数值，不算。 */
function englishWordCount(text: string): number {
  let words = 0;
  for (const run of text.match(/[A-Za-z0-9_.:'%-]+/g) ?? []) {
    if (/^[A-Za-z]+(?:'[A-Za-z]+)?$/.test(run.replace(/[.,:;!?]+$/, ''))) words += 1;
  }
  return words;
}

/**
 * 不像正式报告：以英文打草稿的词开头，或去掉代码和路径后没有中文、中文字数少于英文单词数。
 * 原来按「中文不足非空白字符的三成」判，表格里的文件名、贴上来的测试输出都算成英文，
 * 回执里 9 次催写有 3 次催的是中文正式报告，每次白发一个请求（2026-11-23 统计）。
 */
function looksLikeDraftReport(body: string): boolean {
  if (DRAFT_REPLY_PREFIX.test(body)) return true;
  const prose = proseOf(body);
  const chinese = (prose.match(/[\u4e00-\u9fff]/g) ?? []).length;
  return chinese === 0 || chinese < englishWordCount(prose);
}

/**
 * 打日志用的事件副本：事件里 type 为 image 的块的 data 换成「省略 N 字符」。
 * 只用于日志那一行，交给模型的消息和存进会话的消息都不动；返回新对象，不改入参。
 */
export function redactImageDataForLog(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(redactImageDataForLog);
  if (typeof value !== 'object' || value === null) return value;
  const record = value as Record<string, unknown>;
  const redacted: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(record)) {
    // 只换图片块的 base64：一张 5 MB 的图约 13 MB，整段进日志会把日志撑爆
    if (key === 'data' && record['type'] === 'image' && typeof item === 'string') {
      redacted[key] = `省略 ${item.length} 字符`;
    } else {
      redacted[key] = redactImageDataForLog(item);
    }
  }
  return redacted;
}

/** 跑一次命令行任务，返回进程退出码（0 成功，1 失败）。 */
export async function runCli(args: CliArgs, deps: CliDeps): Promise<number> {
  const env = deps.env ?? process.env;
  // 只有环境变量被明确给了空串才是外壳推来的免密启动；没给变量不算。
  const keylessLaunch = env[FENG_MODEL_ENV.apiKey] === '';
  const secrets: (string | undefined)[] = [
    env[FENG_MODEL_ENV.apiKey],
    deps.settings?.模型.密钥,
  ].filter((value) => value);
  const output = deps.log ?? ((line: string) => console.log(line));
  const log = (line: string) => output(redactSecretText(line, secrets));
  if (args.version) {
    log(renderLogo(FENG_VERSION));
    return 0;
  }
  const notice = modelEnvironmentNotice(env);
  if (notice) log(notice);
  if (args.selfCheck) {
    const items = await runSelfCheck(deps.home ?? FENG_HOME, env);
    for (const item of items) {
      log(`${item.ok ? '通过' : '没过'}：${item.name}（${item.detail}）`);
    }
    const ok = items.every((item) => item.ok);
    log(JSON.stringify({ type: 'self_check', ok, version: FENG_VERSION, items }));
    return ok ? 0 : 1;
  }

  // 只有空白也当没给：派活命令拼错时任务原文会变成一个空格，不能白起一轮模型。
  if (!args.task || args.task.trim() === '') {
    throw new Error('缺少任务文字');
  }

  let cwd = args.cwd ?? process.cwd();
  let settings = deps.settings;
  if (!settings) {
    throw new Error('缺少设置');
  }
  settings = applyModelEnvironment(settings, env).settings;
  if (settings.模型.密钥) secrets.push(settings.模型.密钥);

  // --tools 点名时只给点名的：风自己的工具写名字，MCP 服务器写「mcp:服务器名」；没点名就按设置和 MCP 配置。
  const requested = args.tools
    ?.split(',')
    .map((name) => name.trim())
    .filter((name) => name.length > 0);
  const toolNames = requested
    ? requested.filter((name) => !name.startsWith(MCP_TOOLS_ARG_PREFIX))
    : Object.entries(settings.工具)
        .filter(([, enabled]) => enabled)
        .map(([name]) => name);
  const requestedMcp = requested
    ?.filter((name) => name.startsWith(MCP_TOOLS_ARG_PREFIX))
    .map((name) => name.slice(MCP_TOOLS_ARG_PREFIX.length));
  for (const name of toolNames) {
    if (!allToolNames.has(name as ToolName)) {
      throw new Error(`未知工具名: ${name}`);
    }
  }
  if (requestedMcp?.some((name) => name.length === 0)) {
    throw new Error(`--tools 里的 ${MCP_TOOLS_ARG_PREFIX} 后面要写服务器名`);
  }
  const mode = resolveWorkMode(settings, args.mode);
  // 同一会话共享重复读记录；压缩后清空，别让模型反复读同一段浪费额度。
  const readCache = new ReadDedupCache();
  // 挂了任务中心就把 bash 的静默/超时看门狗改成只报警，并把「停当前命令」的口子留给上级遥控。
  const commandControl: CommandControl = {};
  const ptcControl: CommandControl = {};
  const toolOptions: ToolsOptions = {
    read: { cache: readCache },
    ...(args.taskId === undefined
      ? {}
      : {
          bash: {
            watchMode: 'alert_only' as const,
            onCommandAlert: (alert) =>
              reportWatchAlert({
                kind: `bash_${alert.kind}`,
                reason: alert.kind,
                detail:
                  alert.kind === 'system'
                    ? `命令因本机系统资源故障失败（不是代码问题，别改代码）：${alert.command}`
                    : `命令${alert.kind === 'silent' ? '静默' : '超时'}预警（只报警，未擅杀）：${alert.command}`,
                command: alert.command,
                elapsedMs: alert.elapsedMs,
                tailOutput: alert.tailOutput,
              }),
            commandControl,
          },
        }),
  };
  const nativeTools = toolNames.map((name) => createTool(name as ToolName, cwd, toolOptions));
  // 点名的 MCP 服务器先在这里核对：配置里没有就报错，不建会话文件；真去连放到建智能体之前，连接开着的那段尽量短。
  // 调用方交来的总是接上，和配置文件里重名的用调用方那份。
  const extraMcp = deps.extraMcpServers ?? [];
  const extraNames = new Set(extraMcp.map((server) => server.name));
  const mcpServers = [
    ...selectMcpServers(deps.mcpConfig, requestedMcp).filter(
      (server) => !extraNames.has(server.name),
    ),
    ...extraMcp,
  ];

  // 派活带了路线的 effort 就用路线的，没带用设置里的；认不出按自动。
  const routeThinking = env[FENG_THINKING_LEVEL_ENV];
  const chosenThinking = normalizeThinkingLevel(
    typeof routeThinking === 'string' && routeThinking.trim() !== ''
      ? routeThinking
      : settings.模型.思考程度,
  );
  // 自定义模型不声明单档，按 pi-ai 默认六档全支持；anthropic 能关思考，openai-completions 的档里没有关。
  const sendThinking = closestThinkingLevel(chosenThinking, MODEL_THINKING_LEVELS, {
    canDisableThinking: settings.模型.接口 !== 'openai-completions',
  });
  const model: AnyApiModel = {
    id: settings.模型.模型名,
    name: settings.模型.模型名,
    api: settings.模型.接口,
    provider: settings.模型.服务,
    baseUrl: settings.模型.地址,
    input: ['text', 'image'],
    // 按所选档发思考：none 时把 off 留成可用档，让 anthropic 写 thinking:disabled；
    // 其余（含自动）把 off 映射 null，不写关思考参数。自动本来就不带 reasoning。
    reasoning: settings.模型.接口 === 'anthropic-messages' || sendThinking !== undefined,
    ...(settings.模型.接口 === 'anthropic-messages'
      ? { compat: { allowEmptySignature: true } }
      : {}),
    ...(sendThinking === 'off' ? {} : { thinkingLevelMap: { off: null } }),
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    // 只是带给模型定义的窗口（请求的 max_tokens 按它夹，pi 原有的做法，这里不动）；
    // 压缩不再看它，缺这一项按 0 处理，等于不声明窗口，也不报错。
    contextWindow: settings.模型.上下文窗口 ?? 0,
    maxTokens: settings.模型.单次最多输出,
  };

  const sessionsDir = deps.sessionsDir ?? getSessionsDir();
  if (args.session !== undefined && args.sessionId !== undefined) {
    throw new Error('--session 和 --session-id 只能给一个');
  }
  if (args.sessionId !== undefined && !SESSION_ID_PATTERN.test(args.sessionId)) {
    throw new Error(
      `--session-id 只能用字母、数字、下划线和连字符，最长 128 个字：${args.sessionId}`,
    );
  }
  const resumeId =
    args.session ??
    (args.sessionId !== undefined && existsSync(sessionFile(sessionsDir, args.sessionId))
      ? args.sessionId
      : undefined);

  // 系统提示词只在新开会话时拼一次：续接时会话开头已有那份，换掉它整段缓存就废了。
  // 缺段落文件在这里就报错退出，不建会话文件，也不带着半份规矩开工。
  // 项目规则跟着一起进：工作目录从 git 仓库根到当前目录，每层有 AGENTS.md 就读，根在前、近的在后。
  // 中途切工作目录不重读（续接沿用会话开头那份），下次开会话再读。
  const loadedPrompt = resumeId
    ? undefined
    : withProjectRules(
        deps.loadSystemPrompt?.() ?? EMPTY_SYSTEM_PROMPT,
        (deps.readProjectRules ?? collectProjectRules)(cwd),
      );

  const userAgent = `feng/${FENG_VERSION} (${process.platform}; node/${process.version}; ${process.arch})`;
  let sessionId: string;
  let messages: AgentMessage[];
  if (resumeId) {
    sessionId = resumeId;
    // 续接：先修掉被掐断的结尾，再把修好的历史落盘，续跑不会重复旧消息。
    messages = prepareResumedMessages(readSession(sessionFile(sessionsDir, sessionId)));
  } else {
    sessionId = args.sessionId ?? randomUUID();
    messages = [];
  }

  // 任务中心：给了 --task-id 就把这一轮挂上去，编号定下来就标「在做」，占了就报原因不开工。
  const taskId = args.taskId;
  // 成员编号用 feng：任务中心和右栏按它认人，写成显示名「风」会被当成「已移走的成员」。
  const taskWho = args.who ?? 'feng';
  /** 按 git 读这次改了什么、最后交在哪个提交上；测试注入假的。 */
  let gitRun: GitRunner = deps.gitRun ?? makeGitRunner(cwd);
  /** 开工时的提交号：交回时按它和现在的差别算这次改了哪些文件。 */
  let taskBaseCommit: string | undefined;
  /** 没拿到工作副本时记一句，交回里写明照旧在原目录做。 */
  let workspaceFallback = '';
  /**
   * 本会话写文件、改文件这两个工具写过的路径（相对工作目录、正斜杠）。
   * 共享主仓里的 git 改动混着别的成员没提交的活和别人的提交，交回只报这一份。
   */
  const sessionWrittenFiles = new Set<string>();
  let taskBridge = deps.taskBridge;
  /** 这座桥是这次自己开的（连管道或直写），跑完要关；调用方交来的桥不关。 */
  let ownTaskBridge = false;
  if (taskId !== undefined && taskBridge === undefined) {
    try {
      taskBridge = await openTaskBridge(env['FENG_DATA_DIR'], log, {
        connectTaskPipe: deps.connectTaskPipe ?? connectTaskPipeLink,
        // 测试注入了假管道就由它决定连不连，别拿真默认管道去探、误连到用户开着的后台。
        probeInstalledPipe:
          deps.connectTaskPipe === undefined
            ? connectInstalledBackendPipe
            : (deps.probeInstalledPipe ?? (() => Promise.resolve(undefined))),
        openDirectTaskBridge: deps.openDirectTaskBridge ?? openDirectTaskBridge,
        ensureBase:
          deps.ensureBase ??
          ((dataRoot: string) =>
            ensureBasePipeAddress({
              dataRoot,
              repoRoot: fileURLToPath(new URL('../../..', import.meta.url)),
              env: process.env,
              timeoutMs: 15_000,
            })),
      });
      ownTaskBridge = true;
    } catch (error) {
      log(
        JSON.stringify({
          type: 'task_board',
          action: 'startBySelf',
          ok: false,
          error: `任务中心连不上：${error instanceof Error ? error.message : String(error)}`,
        }),
      );
      return 1;
    }
  }
  /** 起过活（标成在做）；收尾没走到时才在 finally 里放回队里。 */
  let taskStarted = false;
  /** 收尾已经交回或放回；异常时留 false，交给 finally 按「会话中断」放回。 */
  let taskSettled = false;
  /** 心跳被拒、这件已经不归本会话时的原因；非空就不再发模型请求，收尾不交回、不卡住、不放回。 */
  let taskNoLongerOurs = '';
  /** 交回（submit）已经发出去还没回：这时收到关停不再放回，免得把交上去的又放回队里。 */
  let taskSettling = false;
  /** 做完了、交回却一直没交上时的交回摘要：会话收尾时标卡住带上它，不按「会话中断」放回重做。 */
  let unsentSubmitSummary = '';
  /**
   * 风应用拒过的动作：只停用这一个，桥留着给别的动作（版本旧时心跳、交回全被拒，会话照常做完）。
   */
  const refusedActions = new Set<string>();
  /** 发一条任务中心命令：动作、这个动作认的角色、除编号外的入参。没挂上就什么也不发。 */
  const sendTaskCommand = async (
    action: string,
    actorRole: 'scheduler' | 'dispatcher' | 'executor',
    input: Record<string, unknown>,
    // 只给开工登记用：管道 30 秒没回时原样重发一次，任务中心认得出是同一件；别处照旧每条新号。
    fixedRequestId?: string,
  ): Promise<TaskCommandResult> => {
    if (taskBridge === undefined || taskId === undefined) return { ok: true, error: '' };
    // 风应用已经拒过这个动作：不再往管道里发，别的动作照发。
    if (refusedActions.has(action)) return { ok: false, error: TASK_ACTION_DISABLED_ERROR };
    // 每条命令一个编号：同一件事重发时任务中心认得出是同一件，不会记两遍；回执也全靠它认。
    const requestId = fixedRequestId ?? randomUUID();
    const command = {
      pluginId: 'task-board',
      event: 'task-board/command',
      payload: {
        op: 'center',
        action,
        actor: { role: actorRole, memberId: taskWho },
        input: { taskId, ...input },
        requestId,
      },
    };
    let reply: unknown;
    try {
      reply = await taskBridge.sendCommand(command);
    } catch (error) {
      // 风应用版本旧、不认这个动作时回的就是这一句：只停用这一个动作并记一行，桥留着给别的动作，照常干活、不退。
      const message = error instanceof Error ? error.message : String(error);
      if (message.includes(TASK_ACTION_REFUSED)) {
        refusedActions.add(action);
        log(
          JSON.stringify({
            type: 'task_board',
            action,
            ok: false,
            error: TASK_ACTION_DISABLED_ERROR,
          }),
        );
        return { ok: false, error: TASK_ACTION_DISABLED_ERROR };
      }
      throw error;
    }
    const result = centerResultOf(reply, requestId);
    log(JSON.stringify({ type: 'task_board', action, ok: result.ok, error: result.error }));
    return result;
  };

  /**
   * 自领改码件备工作副本：走派活插件的管道命令（任务中心动作表里没有 prepareWorkspace，
   * 真正建副本的在派活接线）。只给 scheduler 发、只认这个请求号的回执；副本是异步建的，
   * 回执没到就按原请求号重发几次（派活那头幂等，副本建好再调直接复用原路径）。
   */
  const sendWorkspaceCommand = async (): Promise<string | undefined> => {
    if (taskBridge === undefined || taskId === undefined) return undefined;
    const requestId = randomUUID();
    const command = {
      pluginId: 'dispatch',
      event: 'dispatch/command',
      payload: {
        op: 'prepareWorkspace',
        // action 给测试里的假桥认领同一条命令；派活服务端按 op 分派。
        action: 'prepareWorkspace',
        actor: { role: 'scheduler', memberId: taskWho },
        input: { taskId },
        requestId,
      },
    };
    for (let attempt = 0; attempt < WORKSPACE_PREPARE_ATTEMPTS; attempt += 1) {
      let reply: unknown;
      try {
        reply = await taskBridge.sendCommand(command);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        log(
          JSON.stringify({
            type: 'task_board',
            action: 'prepareWorkspace',
            ok: false,
            error: message,
          }),
        );
        return undefined;
      }
      const path = workspacePathOf(reply, requestId);
      if (path !== undefined) return path;
      if (attempt === WORKSPACE_PREPARE_ATTEMPTS - 1) break;
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, WORKSPACE_PREPARE_RETRY_MS);
        timer.unref?.();
      });
    }
    return undefined;
  };

  /**
   * 有未解除的看门狗预警时：只立刻补发一条心跳，让上级遥控指令秒级送达，之后照常态 30 秒。
   * 不再 5 秒一跳——任务中心变慢时，多会话一起 5 秒跳只会越堵越密。
   */
  function setWatchAlertActive(active: boolean): void {
    if (!active) return;
    // 上一条还没回就不发（不越堵越密）；已排的下一拍清掉，补发完再照常态重排。
    if (heartbeatInFlight) return;
    if (heartbeatTimer !== undefined) {
      clearIntervalFn(heartbeatTimer);
      heartbeatTimer = undefined;
    }
    void sendHeartbeat().finally(() => {
      if (!heartbeatStopped) scheduleHeartbeat();
    });
  }

  /** 看门狗预警立即上报：只报警、不擅杀，请上级定夺。 */
  function reportWatchAlert(input: {
    kind: string;
    reason: string;
    detail: string;
    command?: string;
    elapsedMs?: number;
    tailOutput?: string;
  }): void {
    if (taskId === undefined || taskBridge === undefined) return;
    setWatchAlertActive(true);
    void sendTaskCommand('watchAlert', 'executor', {
      kind: input.kind,
      reason: input.reason,
      detail: input.detail,
      ...(input.command === undefined ? {} : { command: input.command }),
      ...(input.elapsedMs === undefined ? {} : { elapsedMs: input.elapsedMs }),
      ...(input.tailOutput === undefined ? {} : { tailOutput: input.tailOutput }),
    }).catch(() => undefined);
  }

  /** 消费心跳回执里的上级指令：停当前命令、停会话、只重问这一次、放行挂起的复读轮次。 */
  function handleWatchCommand(command: WatchCommand): void {
    if (command.seq <= lastAckedSeq) return;
    lastAckedSeq = command.seq;
    // 下一拍心跳带上回执号，任务中心据此清掉这条指令。
    pendingAckSeq = command.seq;
    log(
      JSON.stringify({
        type: 'watch_command',
        seq: command.seq,
        action: command.action,
        guidance: command.guidance,
      }),
    );
    if (command.action === 'stop_command') {
      commandControl.stopCurrent?.({ guidance: command.guidance });
      ptcControl.stopCurrent?.({ guidance: command.guidance });
      const advice = command.guidance === '' ? '请换一种做法' : command.guidance;
      agent.steer({
        role: 'user',
        content: [
          {
            type: 'text',
            text: `上级第 ${command.seq} 号指令叫停当前命令：${advice}。禁止原样重跑这条命令；请按指导意见调整后继续，或收口交回。`,
          },
        ],
        timestamp: Date.now(),
      });
    } else if (command.action === 'stop_session') {
      stoppedBySuperior = true;
      superiorStopReason =
        command.guidance === '' ? repeatReason || '上级叫停会话' : command.guidance;
      agent.abort();
    } else if (command.action === 'retry_request') {
      // 首包后断流、首包等太久：只重问当前这一次，会话和已读内容都留着（watchdog 的 retryNow）。
      // 没在等请求时忽略，写一行便于回看；watchdog 也有自己的兜底。
      if (currentWatchdogRetryNow !== undefined) {
        currentWatchdogRetryNow();
      } else {
        log(JSON.stringify({ type: 'retry_request', ignored: true, reason: '当前没有在等的请求' }));
      }
      setWatchAlertActive(false);
    } else if (command.action === 'continue') {
      setWatchAlertActive(false);
    }
    if (repeatSuspended) {
      repeatDecisionPending = true;
      repeatDecisionResolve?.();
    }
  }

  /** 复读挂起时停在这一步，等心跳带回上级处置再往下走。 */
  function waitForRepeatDecision(): Promise<void> {
    if (!repeatSuspended || repeatDecisionPending) {
      repeatDecisionPending = false;
      return Promise.resolve();
    }
    return new Promise<void>((resolve) => {
      repeatDecisionResolve = resolve;
    });
  }

  /** 报平安时带的当前动作：请求一发出就是等模型回话；流事件与工具起落时换。 */
  const doingState = {
    text: WAITING_DOING,
    since: Date.now(),
    timeoutMs: undefined as number | undefined,
  };
  /** 本次请求的起点与首个流事件是否已记：每次请求（turn_start）重置。 */
  let requestStartMs = doingState.since;
  let firstEventLogged = false;
  /** 上一条心跳还没回：在飞时不发下一条，免得多条一起堵在任务中心。 */
  let heartbeatInFlight = false;
  /** 在飞时又有真动静：记一笔，等那条回来再补发一条带 activity 的，不往堵着的任务中心里叠。 */
  let activityPending = false;
  /** 连续发不出去几次：按 30/60/120 秒退避，成功一次清零。 */
  let heartbeatFailures = 0;
  /** 已处理过的上级指令号、下一拍要带回的回执号：同一条不重复执行。 */
  let lastAckedSeq = 0;
  let pendingAckSeq: number | undefined;
  /** 上级叫停会话：留下现场、收口时放回，不再往下发模型请求。 */
  let stoppedBySuperior = false;
  let superiorStopReason = '';
  /** 复读第二次命中后挂起等上级；continue 放行，stop_session 停会话。 */
  let repeatSuspended = false;
  let repeatReason = '';
  let repeatDecisionPending = false;
  let repeatDecisionResolve: (() => void) | undefined;
  /** 当前请求的「只重问这一次」口子：请求开始前没有，结束后清掉；收到定夺时没有就忽略。 */
  let currentWatchdogRetryNow: (() => void) | undefined;
  /** 换当前动作：只有文字真的变了才改起点；状态没变就保持 doingSince，超时只在工具自带时带。 */
  const updateDoing = (text: string, timeoutMs?: number): void => {
    if (doingState.text !== text) {
      doingState.text = text;
      doingState.since = Date.now();
    }
    doingState.timeoutMs = timeoutMs;
  };
  /**
   * 报一次平安：sendTaskCommand 自己记回执；桥抛错在这里记一行，绝不影响干活、退出。
   * 上一条还没回就不发下一条：任务中心变慢时，多会话一起塞只会越堵越密。
   * 发不出去（桥抛错）按 30/60/120 秒退避重排，成功一次就恢复 30 秒；回执被拒就停心跳；
   * 原因说这件已不归本会话（已交回、作废、不在做、找不到）时连模型请求一起停，
   * 收尾只记一行、不再交回等，免得接着干、接着反复交回同一件。
   * activity 为真时顺带刷真动静：工具跑完这种真干过活的时刻，光报平安不算进展。
   */
  const sendHeartbeat = async (activity = false): Promise<void> => {
    if (taskBridge === undefined || taskId === undefined) return;
    // 上一条在飞就不再塞：定时拍直接跳过；真动静（请求开始、工具跑完）只记一笔，那条回来后补发一条。
    // 以前真动静照发不误，任务中心一慢，一个会话十来条心跳同时在飞（同一根管道按顺序处理），
    // 排在后面的全等满 30 秒超时（2026-12-09 换版后各成员成串报「风没回这条任务中心命令」）。
    if (heartbeatInFlight) {
      if (activity) activityPending = true;
      return;
    }
    heartbeatInFlight = true;
    try {
      const sent = await sendTaskCommand('heartbeat', 'dispatcher', {
        pid: process.pid,
        doing: doingState.text,
        doingSince: doingState.since,
        ...(doingState.timeoutMs !== undefined ? { doingTimeoutMs: doingState.timeoutMs } : {}),
        ...(activity ? { activity: true } : {}),
        // 收到上级指令后下一拍带回回执号，任务中心据此清掉指令。
        ...(pendingAckSeq === undefined ? {} : { ackCommandSeq: pendingAckSeq }),
      });
      if (sent.ok) {
        pendingAckSeq = undefined;
        // 成功一次就恢复常态：清掉连续失败的退避。
        heartbeatFailures = 0;
      }
      // 任务卡里还挂着预警就立刻补发一条，但不加快节奏；预警解除后照常 30 秒。
      if (isRecord(sent.task) && isRecord(sent.task['claim'])) {
        setWatchAlertActive(sent.task['claim']['watchAlert'] !== undefined);
      }
      // 心跳回执里的遥控指令：这里消费，不另开一条长连接。
      if (sent.watchCommand !== undefined) handleWatchCommand(sent.watchCommand);
      // 心跳被拒了：再报也白报，先停心跳计时器。
      if (!sent.ok) stopHeartbeat();
      // 这件已经不归本会话（已交回、作废、不在做、找不到）：停掉模型请求，收尾只记一行，不再交回、卡住、放回。
      if (isTaskNoLongerOurs(sent.error)) {
        taskNoLongerOurs = sent.error;
        agent.abort();
      }
    } catch (error) {
      // 发不出去：记一次失败，按退避重排下一拍，不擅自停心跳。
      heartbeatFailures += 1;
      log(
        JSON.stringify({
          type: 'task_board',
          action: 'heartbeat',
          ok: false,
          error: error instanceof Error ? error.message : String(error),
        }),
      );
    } finally {
      heartbeatInFlight = false;
      if (activityPending && !heartbeatStopped) {
        activityPending = false;
        void sendHeartbeat(true);
      }
    }
  };
  /** 心跳计时器：自调度，上一条没回不排下一条；unref 掉，不挂在模型轮次上，会话结束、被关停时清掉。 */
  let heartbeatTimer: ReturnType<typeof setInterval> | undefined;
  /** 心跳被主动停掉：停后不再自调度，直到重新开工再排。 */
  let heartbeatStopped = false;
  const intervalFn = deps.setIntervalFn ?? globalThis.setInterval;
  const clearIntervalFn = deps.clearIntervalFn ?? globalThis.clearInterval;

  /** 下一拍隔多久：连续失败按 30/60/120 秒退避，成功恢复 30 秒；预警不加快。 */
  const nextHeartbeatDelayMs = (): number => {
    if (heartbeatFailures <= 0) return HEARTBEAT_INTERVAL_MS;
    return (
      HEARTBEAT_BACKOFF_MS[Math.min(heartbeatFailures - 1, HEARTBEAT_BACKOFF_MS.length - 1)] ??
      HEARTBEAT_INTERVAL_MS
    );
  };

  /** 排下一拍心跳：已停、上一条还在飞、或已排过就不再排。 */
  const scheduleHeartbeat = (): void => {
    if (heartbeatStopped || heartbeatInFlight || heartbeatTimer !== undefined) return;
    heartbeatTimer = intervalFn(() => {
      // 这一拍已触发：已停就不再发；否则清掉当前拍，等回执回来再按当前状态重排，不叠拍。
      if (heartbeatStopped) {
        heartbeatTimer = undefined;
        return;
      }
      clearIntervalFn(heartbeatTimer);
      heartbeatTimer = undefined;
      void sendHeartbeat().finally(() => {
        if (!heartbeatStopped) scheduleHeartbeat();
      });
    }, nextHeartbeatDelayMs());
    (heartbeatTimer as { unref?: () => void }).unref?.();
  };

  const startHeartbeat = (): void => {
    heartbeatStopped = false;
    if (heartbeatTimer !== undefined) clearIntervalFn(heartbeatTimer);
    heartbeatTimer = undefined;
    scheduleHeartbeat();
  };
  const stopHeartbeat = (): void => {
    heartbeatStopped = true;
    if (heartbeatTimer === undefined) return;
    clearIntervalFn(heartbeatTimer);
    heartbeatTimer = undefined;
  };

  const signalSource: SignalSource = deps.signalSource ?? process;
  const exitProcess = deps.exit ?? ((code: number) => process.exit(code));
  const shutdownTimeoutMs = deps.shutdownTimeoutMs ?? DEFAULT_SHUTDOWN_TIMEOUT_MS;
  /**
   * 结束命令工具派生的后台子进程树：进程一退，它们就成了没人管的孤儿进程。
   * 关停信号和主流程收尾两条退出路径都调；出错只记一行，不挡退出。
   */
  const killDetachedChildren = deps.killDetachedChildren ?? killTrackedDetachedChildren;
  const stopDetachedChildren = (): void => {
    try {
      killDetachedChildren();
    } catch (error) {
      log(
        JSON.stringify({
          type: 'cleanup',
          action: 'kill_detached_children',
          ok: false,
          error: error instanceof Error ? error.message : String(error),
        }),
      );
    }
  };
  /** 关停只处理一次：连按两下 Ctrl+C 不重复发命令。 */
  let shuttingDown = false;
  /**
   * 被关掉时（Ctrl+C、SIGTERM、终端窗口关掉、Ctrl+Break）：这一轮还挂在「在做」上就先经任务中心放回队里，
   * 发完或等够时间就退。已经交回、正在交回的不动，免得把交上去的又放回去。
   */
  const onShutdown = async (signal: string): Promise<void> => {
    if (shuttingDown) return;
    shuttingDown = true;
    stopHeartbeat();
    // 先收掉后台子进程：放回队里要等任务中心回话，别让它们在这段时间里接着跑、退出后变孤儿。
    stopDetachedChildren();
    if (taskStarted && !taskSettled && !taskSettling && taskNoLongerOurs === '') {
      let timer: ReturnType<typeof setTimeout> | undefined;
      let timedOut = false;
      try {
        await Promise.race([
          sendTaskCommand('requeue', 'dispatcher', {
            reason: SHUTDOWN_REQUEUE_REASONS[signal] ?? SHUTDOWN_REQUEUE_REASONS['SIGINT'],
          }),
          new Promise<void>((resolve) => {
            timer = setTimeout(() => {
              timedOut = true;
              resolve();
            }, shutdownTimeoutMs);
          }),
        ]);
      } catch {
        // 桥不通了：进程马上退，错误不再记。
      } finally {
        if (timer !== undefined) clearTimeout(timer);
      }
      if (timedOut) {
        log(
          JSON.stringify({
            type: 'task_board',
            action: 'requeue',
            ok: false,
            error: `任务中心没回话（等了 ${shutdownTimeoutMs} 毫秒），照退`,
          }),
        );
      }
      // 已经试过一次：进程马上退，finally 里不再重发。
      taskSettled = true;
    }
    exitProcess(SHUTDOWN_SIGNAL_CODES[signal] ?? 1);
  };
  // 带 --task-id 才接住关停信号：没挂任务中心就按系统默认的退法，不必多绕一层。
  const shutdownHandlers: { signal: string; handler: () => void }[] = [];
  if (taskId !== undefined) {
    for (const signal of Object.keys(SHUTDOWN_SIGNAL_CODES)) {
      const handler = () => void onShutdown(signal);
      signalSource.on(signal, handler);
      shutdownHandlers.push({ signal, handler });
    }
  }
  const writer = createSessionWriter(
    sessionFile(sessionsDir, sessionId),
    redactSecrets(messages.map(cleanAssistantMessage), secrets),
  );
  // 内部状态保留原始内容；只有会话快照走清洗、脱敏副本。
  const sessionWriter = {
    sync: (nextMessages: AgentMessage[]) =>
      writer.sync(redactSecrets(nextMessages.map(cleanAssistantMessage), secrets)),
  };

  /** 空回复原样重试、催促重试、看门狗超时重试共用这一套计数。 */
  const counters: TurnCounters = {
    consecutive: 0,
    emptyRetries: 0,
    nudges: 0,
    waitRetries: 0,
    total: 0,
    // 原样重试 4 次再催：2026-12-10 统计原样重试救回约六成五、催促只救回三成，催促还会留在对话里。
    emptyRetryLimit: 4,
    nudgeLimit: 2,
    timeoutNudgeLimit: 1,
    totalLimit: 12,
  };

  // 上游回 429/5xx：先让 pi 按 retry-after 退避重试（等待超过 60 秒的直接报错）。
  // 以前没传 maxRetries（pi 默认 0），一遇限流就立刻原样重发；现在等不了的交回下面的失败流程。
  const retryingStream: StreamFn = (model, context, options) =>
    (deps.streamFn ?? streamSimple)(model, context, {
      ...options,
      ...(keylessLaunch && options?.apiKey === '' ? { apiKey: KEYLESS_API_KEY } : {}),
      maxRetries: MODEL_MAX_RETRIES,
      maxRetryDelayMs: MODEL_MAX_RETRY_DELAY_MS,
    });
  const sessionStream = withSessionAffinity(
    withWebSearch(retryingStream, settings.模型.联网搜索 !== false),
    sessionId,
  );
  const sleepFn =
    deps.sleepFn ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const watchdoggedStream = withIdleWatchdog(sessionStream, {
    timeoutMs: deps.timeoutMs ?? DEFAULT_WATCHDOG_MS,
    ...(deps.setTimeoutFn ? { setTimeoutFn: deps.setTimeoutFn } : {}),
    ...(deps.clearTimeoutFn ? { clearTimeoutFn: deps.clearTimeoutFn } : {}),
    onIdle: () => {
      log(JSON.stringify({ type: 'timeout' }));
      agent.abort();
    },
    onLog: log,
    // 首个事件超时重发同一请求：报一拍平安续上租约，任务中心不判失联；
    // 不带 activity：同一拍刚报的看门狗预警会被带 activity 的心跳立刻清掉，上级就看不到了。
    onRetry: () => {
      void sendHeartbeat(false);
    },
    // 每次请求开始把「只重问这一次」的口子交给命令行，由任务中心定夺时调。
    onControl: (control) => {
      currentWatchdogRetryNow = control.retryNow;
    },
    ...(args.taskId === undefined
      ? {}
      : {
          alertOnlyOnIdle: true,
          onAlert: (info) =>
            reportWatchAlert({
              kind: `watchdog_${info.kind}`,
              reason: info.reason,
              detail: `流看门狗预警（只报警、不中止请求）：${info.reason}`,
              elapsedMs: info.elapsedMs,
            }),
        }),
  });

  let lastRepeatHit: RepeatHit | undefined;
  let stoppedByRepeat = false;
  const escalation = createRepeatEscalation(args.taskId === undefined ? 'stop' : 'alert_only');
  const toolLoopTracker = new ToolLoopTracker();

  /** 每次命中只写一行日志：第一次继续，第二次结束；风不做「让用户选」。 */
  const handleRepeatHit = (hit: RepeatHit): boolean => {
    const decision = escalation.handle(hit);
    log(
      JSON.stringify({
        type: 'repeat_interrupt',
        reason: '复读中断',
        检测类型: hit.detection,
        计数: hit.count,
        样本: hit.sample.slice(0, 80),
        第几次命中: decision.hitNumber,
        attempt: decision.hitNumber,
        limit: 2,
        kind: hit.kind,
        samples: [hit.sample.slice(0, 80)],
        repeats: hit.count,
      }),
    );
    if (decision.action === 'stop') {
      stoppedByRepeat = true;
      log(
        JSON.stringify({
          type: 'error',
          reason: 'repeat-loop',
          message: `复读命中后任务中止（未完成）：${describeHit(hit)}`,
        }),
      );
      return false;
    }
    if (decision.action === 'alert') {
      // 第二次复读：不静默强停、不丢原因；报给上级后挂起等 watchCommand。
      repeatReason = describeHit(hit);
      repeatSuspended = true;
      reportWatchAlert({
        kind: 'repeat_loop',
        reason: repeatReason,
        detail: `复读预警，当前轮次已挂起等上级处置：${repeatReason}`,
      });
      log(
        JSON.stringify({
          type: 'stopped',
          reason: `复读预警挂起，等上级指令：${repeatReason}`,
        }),
      );
    }
    return true;
  };

  // 正文复读在流式输出里判；工具循环在 finishTurn 里判，两者共用上面的命中阶梯。
  const guardedStream = withRepeatGuard(watchdoggedStream, {
    onRepeat: (hit) => {
      lastRepeatHit = hit;
    },
    ...(args.taskId === undefined ? {} : { stopMode: 'alert_only' as const }),
  });

  // 上下文压缩只留作兜底：默认把请求照原样发，压不压、压多少交给上游（Magpie 那边已设 512k）。
  // 只在两种上游明确信号下才调用压缩器：报「上下文超长」错误（下方 overflowErrorOf）、
  // 或返回 length 截断（下面的 compactAfterLength）。阈值不再拿来主动触发。
  const compactionSettings = defaultCompactionSettings(model);
  const compactor = createCompactor({
    model,
    // 摘要请求只挂看门狗：复读守卫只负责主请求，免得压缩阶段的判断混进主循环的重试计数。
    streamFn: watchdoggedStream,
    settings: compactionSettings,
    getApiKey: () =>
      keylessLaunch && settings.模型.密钥 === '' ? KEYLESS_API_KEY : settings.模型.密钥,
    onWarning: (warning) => {
      log(
        JSON.stringify({
          type: 'compaction_warning',
          reason: warning.reason,
          message: warning.message,
          compactions: warning.compactions,
          windowMs: warning.windowMs,
        }),
      );
    },
  });
  const requestBudget = createRequestBudget(readRequestBudget(settings.请求上限));
  let stoppedByBudget = false;
  /** 上下文超长、压不动了：程序自己判出来的中断，照旧放回队里重派。 */
  let stoppedByCompaction = false;
  /** 空闲超时催促的次数用满、整件停下：也是程序自己判出来的中断，同样放回队里重派。 */
  let stoppedByIdleTimeout = false;
  /** 空回复重试和催促都用满才停：也是程序自己判出来的中断，收尾放回队里重派，原因写明哪个模型连着回空。 */
  let stoppedByEmptyReply = false;
  /** 空回复催满时最后一条空回的模型名（AssistantMessage.responseModel），写进放回原因。 */
  let emptyReplyModel = '';
  // 模型额度用完、连不上模型、限流等满次数：收尾时把类别和原始报错写进卡住原因，不报「交回没写状态行」。
  let modelGiveUp:
    { kind: 'quota-exhausted' | 'unreachable' | 'rate-limited'; error: string } | undefined;
  /** 模型把工具调用写成正文、被追问的次数；同一轮最多追问两次。 */
  let textToolCallNudges = 0;

  // MCP 工具和风自己的工具一样进工具表；连不上的服务器只记一行，任务照常跑。连接从这里起，到收尾的 finally 关掉。
  const mcp = await loadMcpTools(mcpServers, {
    log: (line) => log(JSON.stringify({ type: 'mcp_warning', message: line })),
    reservedNames: toolNames,
    ...(deps.connectMcp ? { connect: deps.connectMcp } : {}),
  });
  const mcpTools = mcp.definitions.map((definition) => wrapToolDefinition(definition));
  // ptc 模式在 LLM 边界只发 run_code；原生工具仍注册在执行边界，直呼时由 beforeToolCall 拦下并回话。
  let tools: AnyAgentTool[] = [...nativeTools, ...mcpTools];
  if (mode === 'ptc') {
    const definitions = [
      ...toolNames.map((name) => createToolDefinition(name as ToolName, cwd, toolOptions)),
      ...mcp.definitions,
    ];
    const nativeByName = Object.fromEntries(tools.map((tool) => [tool.name, tool]));
    const baseRuntime = deps.ptcRuntime ?? createQuickJsRuntime();
    // 上级叫停当前命令时只掐这一条 run_code 的运行时信号，会话与别的工具不受影响。
    const runtime: PtcRuntime = {
      async run(request) {
        const controller = new AbortController();
        const onParentAbort = () => controller.abort();
        request.signal?.addEventListener('abort', onParentAbort, { once: true });
        const stopCurrent = () => controller.abort();
        ptcControl.stopCurrent = stopCurrent;
        try {
          return await baseRuntime.run({ ...request, signal: controller.signal });
        } finally {
          request.signal?.removeEventListener('abort', onParentAbort);
          if (ptcControl.stopCurrent === stopCurrent) delete ptcControl.stopCurrent;
        }
      },
    };
    const runCodeDefinition = createRunCodeToolDefinition({
      runtime,
      tools: nativeByName,
      toolDefinitions: definitions,
      cwd,
      // 每个子调用跑完续报一次：整段程序跑着时一直有动静，别拿开头那一次的窗口判失联。
      onSubcall: (event) => {
        log(JSON.stringify(event));
        void sendHeartbeat(true);
      },
      ...(args.taskId === undefined
        ? {}
        : {
            watchMode: 'alert_only' as const,
            onAlert: (alert) =>
              reportWatchAlert({
                kind: `ptc_${alert.kind}`,
                reason: alert.message,
                detail: `ptc 程序预警（只报警、不中止）：${alert.message}`,
                elapsedMs: alert.elapsedMs,
              }),
          }),
    });
    tools = [...tools, wrapToolDefinition(runCodeDefinition)];
  }

  const agent = new Agent({
    initialState: {
      // 续接时 messages 以系统消息开头，agent-core 不会拿这里的值去换。
      systemPrompt: loadedPrompt?.text ?? '',
      model,
      thinkingLevel: sendThinking === 'off' || sendThinking === undefined ? 'off' : sendThinking,
      tools,
      messages,
    },
    streamFn: guardedStream,
    // pi-ai 写请求体前把占位签名换回空串：历史思考块按原样上线，不被降级成文字。
    onPayload: (payload) => restoreEmptyThinkingSignatures(payload),
    convertToLlm: (messages) => {
      const converted = markEmptySignatureThinking(
        messages.filter(
          (message) =>
            message.role === 'system' ||
            message.role === 'user' ||
            message.role === 'assistant' ||
            message.role === 'toolResult',
        ),
      );
      if (mode !== 'ptc') return converted;
      // 只把 run_code 的声明发给模型；原生工具留在执行边界用于拦截直呼，模型看不到。
      return converted.map((message) =>
        message.role === 'system'
          ? {
              ...message,
              toolsAdded: (message.toolsAdded ?? []).filter(
                (tool) => tool.name === RUN_CODE_TOOL_NAME,
              ),
              toolsRemoved: (message.toolsRemoved ?? []).filter(
                (tool) => tool.name === RUN_CODE_TOOL_NAME,
              ),
            }
          : message,
      );
    },
    beforeToolCall: (context) =>
      Promise.resolve(
        mode === 'ptc' && context.toolCall.name !== RUN_CODE_TOOL_NAME
          ? { block: true, reason: DIRECT_NATIVE_CALL_MESSAGE }
          : undefined,
      ),
    getApiKey: () =>
      keylessLaunch && settings.模型.密钥 === '' ? KEYLESS_API_KEY : settings.模型.密钥,
    sessionId,
    identity: { attribution: null, userAgent: { custom: userAgent } },
    // 工具调用签名循环：第一次命中追加用户消息继续，第二次命中结束任务。
    finishTurn: (turn) => {
      // 复读第二次命中后挂起：不再催、不再续轮，等心跳带回上级指令。
      if (repeatSuspended) return { action: 'end' };
      // 每轮就是一次请求：到「收尾提醒」「停下」各记一行，只在还在调工具的那轮插用户消息。
      // 这一轮已经是最终回复就不催：插了只会多起一轮，还把完整交回顶成「见上一条」。
      const spend = requestBudget.record();
      if (spend.kind === 'end') {
        stoppedByBudget = true;
        log(
          JSON.stringify({
            type: 'error',
            reason: 'request-budget',
            message: `请求用到 ${requestBudget.used} 次还没交回报告，强行停下（没做完）`,
          }),
        );
        return { action: 'end' };
      }
      const calledTool = hasToolCall(turn.message);
      if (spend.kind !== 'none') {
        log(
          JSON.stringify({
            type: 'request_budget',
            level: spend.kind === 'wrap-up' ? '收尾提醒' : '停下',
            请求次数: requestBudget.used,
          }),
        );
        // 计数每档只命中一次，再只认调工具的轮次：同一条提醒一次运行里只插一次，最终回复后不再插。
        if (calledTool) {
          agent.steer({
            role: 'user',
            content: [{ type: 'text', text: spend.text }],
            timestamp: Date.now(),
          });
        }
      }
      // 模型把工具调用写成正文（[call name=…]、<invoke …>）：这轮没有真正的工具调用就当场追问，
      // 让它直接调用工具接着干；同一轮最多追问两次，还写成正文就照常收尾。
      if (!calledTool) {
        const body = assistantText(turn.message);
        if (hasTextToolCall(body)) {
          if (textToolCallNudges < TEXT_TOOL_CALL_NUDGE_LIMIT) {
            textToolCallNudges += 1;
            log(
              JSON.stringify({
                type: 'text_tool_call_nudge',
                reason: '工具调用写成了正文，没有执行',
                attempt: textToolCallNudges,
                limit: TEXT_TOOL_CALL_NUDGE_LIMIT,
                原回复: body.slice(0, 80),
              }),
            );
            agent.steer({
              role: 'user',
              content: [{ type: 'text', text: TEXT_TOOL_CALL_NUDGE }],
              timestamp: Date.now(),
            });
            return undefined;
          }
          log(
            JSON.stringify({
              type: 'text_tool_call_stop',
              reason: '追问两次仍把工具调用写成正文，照常收尾',
              nudges: textToolCallNudges,
              原回复: body.slice(0, 80),
            }),
          );
        }
      }
      const hit = toolLoopTracker.recordFromMessage(turn.message);
      if (!hit) return undefined;
      if (!handleRepeatHit(hit)) return { action: 'end' };
      agent.steer({
        role: 'user',
        content: [{ type: 'text', text: REPEAT_NUDGE }],
        timestamp: Date.now(),
      });
      return undefined;
    },
  });

  log(
    JSON.stringify({
      type: 'session',
      id: sessionId,
      cwd,
      mode,
      // 设置里写了模型的上下文窗口才带：群里的用量面板拿它算这段对话占了多少。
      ...(model.contextWindow > 0 ? { contextWindow: model.contextWindow } : {}),
      tools: mode === 'ptc' ? [RUN_CODE_TOOL_NAME] : [...toolNames, ...mcpTools.map((t) => t.name)],
      // 接了哪几台 MCP 服务器、连上没有、各给了哪些工具（ptc 模式下这些工具在 run_code 里调）。
      ...(mcp.servers.length > 0 ? { mcp: mcp.servers } : {}),
      // 这个会话实际用的那份提示词：版本号相同说明开头逐字节相同；续接的会话没有段落明细。
      systemPrompt: {
        digest: digestOf(agent.state.systemPrompt),
        chars: agent.state.systemPrompt.length,
        ...(loadedPrompt
          ? { sections: loadedPrompt.sections.map((s) => s.名称) }
          : { resumed: true }),
      },
    }),
  );

  /** 首个内容事件（text/thinking/toolcall 的 start/delta/end，以及 done/error）才记首包耗时；start 只是响应头不算。 */
  const noteFirstContentEvent = (): void => {
    if (firstEventLogged) return;
    firstEventLogged = true;
    log(JSON.stringify({ type: 'first_event', ms: Date.now() - requestStartMs }));
  };

  const skipped = new Set(['message_update', 'tool_execution_update']);
  /** 已经报过的实际模型名：回话途中一拿到就报一行 model，右栏不用等这条回完。 */
  let reportedResponseModel = '';
  agent.subscribe((event) => {
    if (event.type === 'turn_start') {
      // 一次模型请求开始：先报等模型回话，记下起点，等第一个内容事件。
      requestStartMs = Date.now();
      firstEventLogged = false;
      updateDoing(WAITING_DOING);
      // 请求发出算一次真动静：上游慢时一次请求要等几分钟，光靠平安心跳会被判失联。
      void sendHeartbeat(true);
    }
    if (event.type === 'message_update') {
      const streamEventType = event.assistantMessageEvent.type;
      // text/thinking/toolcall 的 start/delta/end 都是内容事件，第一个到达才算上游真开口。
      noteFirstContentEvent();
      const answeringModel = responseModelOf(event.message);
      if (answeringModel !== '' && answeringModel !== reportedResponseModel) {
        reportedResponseModel = answeringModel;
        log(JSON.stringify({ type: 'model', model: answeringModel }));
      }
      if (
        streamEventType === 'thinking_start' ||
        streamEventType === 'thinking_delta' ||
        streamEventType === 'thinking_end'
      ) {
        updateDoing(REASONING_DOING);
      } else if (
        streamEventType === 'text_start' ||
        streamEventType === 'text_delta' ||
        streamEventType === 'text_end' ||
        streamEventType === 'toolcall_start' ||
        streamEventType === 'toolcall_delta' ||
        streamEventType === 'toolcall_end'
      ) {
        updateDoing(WRITING_DOING);
      }
    }
    if (event.type === 'tool_execution_start') {
      // 按工具名记下这个会话写过哪些文件：共享主仓交回时只认这一份，不读 git。
      const written = writtenPathOf(event.toolName, event.args, cwd);
      if (written !== undefined) sessionWrittenFiles.add(written);
      updateDoing(
        doingTextOf(event.toolName, event.args),
        doingTimeoutMsOf(event.toolName, event.args),
      );
    } else if (event.type === 'tool_execution_end') {
      // 工具跑完了：长命令的窗口当场收掉（报空 doing），并立刻刷一次真动静——
      // 等外部命令不算进展，跑完才算，别让上一条命令声明的十几分钟继续挂着。
      updateDoing('');
      void sendHeartbeat(true);
    }
    const message =
      event.type === 'message_end' ? (event as { message?: AgentMessage }).message : undefined;
    if (event.type === 'message_end') {
      // 这轮请求结束：之后收到的 retry_request 没有当前请求可重问。
      currentWatchdogRetryNow = undefined;
      // done / error 没有 message_update，助手消息的 end 也是首个内容事件。
      if (message?.role === 'assistant') noteFirstContentEvent();
      // 半截正文后中途断了、或看门狗掐断：不算有进展，别把催促次数清零，否则会一直催下去。
      if (message?.role === 'assistant' && classifyTurn(message) === 'progress') {
        resetConsecutive(counters);
      }
      // 每条消息（用户、助手、工具结果）完成就落盘，进程被杀也不丢已写的。
      sessionWriter.sync(agent.state.messages);
    }
    if (!skipped.has(event.type)) {
      const outputEvent =
        event.type === 'message_end' && message?.role === 'assistant'
          ? { ...event, message: cleanAssistantMessage(message) }
          : event;
      // 只改日志这一行：助手 text 块剥思考，图片块 base64 换成「省略 N 字符」；事件本身不动
      log(JSON.stringify(redactImageDataForLog(outputEvent)));
    }
  });

  // 没有正文的空回复、限流报错：先从会话里删掉再原样重来；只有连续四次还是空才催。
  const removeTrailingEmptyReply = () => {
    const all = agent.state.messages;
    const last = all.at(-1);
    if (
      last?.role === 'assistant' &&
      (classifyTurn(last) === 'empty-reply' ||
        classifyTurn(last) === 'rate-limited' ||
        classifyTurn(last) === 'unreachable')
    ) {
      agent.state.messages = all.slice(0, -1);
      sessionWriter.sync(agent.state.messages);
    }
  };

  /** 会话最后一条用户消息是不是这句催促：连着空回时不连排两条同文用户消息。 */
  const lastUserTextIs = (text: string): boolean => {
    const messages = agent.state.messages;
    for (let index = messages.length - 1; index >= 0; index -= 1) {
      const message = messages[index];
      if (message?.role !== 'user') continue;
      const content = (message as { content?: unknown }).content;
      if (!Array.isArray(content)) return false;
      const parts: string[] = [];
      for (const part of content) {
        if (typeof part !== 'object' || part === null) continue;
        const record = part as Record<string, unknown>;
        if (record['type'] === 'text' && typeof record['text'] === 'string')
          parts.push(record['text']);
      }
      return parts.join('\n') === text;
    }
    return false;
  };

  /** 空回复重试和催促都用满才停：记下「是因为空回催满才停」和最后一条空回的模型名，收尾照中断放回队里。 */
  const stopByEmptyReplyGiveUp = (message: AgentMessage | undefined, reason: string): void => {
    stoppedByEmptyReply = true;
    const responseModel =
      (message as { responseModel?: string } | undefined)?.responseModel ??
      (message as { model?: string } | undefined)?.model ??
      '未知模型';
    emptyReplyModel = responseModel;
    log(
      JSON.stringify({
        type: 'empty_reply_limit',
        reason,
        停因: '空回复催满，收尾放回队里重派',
        responseModel,
        consecutive: counters.consecutive,
        total: counters.total,
      }),
    );
  };

  const promptAgent = async (text?: string): Promise<void> => {
    // 这件已经不归本会话：催促、重试、压缩后续跑都不再发模型请求。
    if (taskNoLongerOurs !== '') return;
    // 复读预警挂起期间不偷偷再起一轮；心跳带回上级处置后由主循环放行。
    if (repeatSuspended && !repeatDecisionPending) return;
    if (typeof text === 'string') await agent.prompt(text);
    else await agent.continue();
  };

  let failed = false;
  // 收尾催写中文报告：同一个任务最多催一次；催过之后再命中就照常结束。
  let reportNudged = false;
  // 早停判定：只说下一步打算、没调工具时催它直接动手，最多催两次；连续计数，正常一轮就清零。
  let intentOnlyNudges = 0;
  // 没写状态行的催促计数：普通文字收尾却没写状态行时先催，最多两次再收尾记卡住。
  let statusLineNudges = 0;

  /** 正文复读被打断后：删掉中断消息，第一次追加用户提醒继续，第二次结束。 */
  const handleRepeatInterrupt = async (): Promise<boolean> => {
    const hit: RepeatHit = lastRepeatHit ?? {
      detection: '正文复读',
      kind: 'content-loop',
      count: 0,
      sample: '',
    };
    lastRepeatHit = undefined;
    agent.state.messages = agent.state.messages.slice(0, -1);
    sessionWriter.sync(agent.state.messages);
    if (!handleRepeatHit(hit)) return false;
    await promptAgent(REPEAT_NUDGE);
    return true;
  };

  // 上下文压力重试共用这一套逻辑：先压掉一部分历史再重发，连续两次都不行才带着原因结束，不直接放弃。
  // 计数按连续次数算：一轮正常收尾（这一轮不是 length 截断）就清零，一件长活里前后多次截断、每次压缩都恢复了的不会攒到第三次停。
  const maxLengthCompactions = 2;
  let lengthCompactions = 0;
  // 收到一次「上下文超长」报错后，重发若仍超长：同一轮只给一次压缩机会，再失败就报原错误。
  let overflowCompacted = false;
  /** 第一次超长报错的原文；重发还失败就把它原样报出去。 */
  let originalOverflowError = '';
  const compactAfterLength = async (
    kind: 'length-empty' | 'length-truncated',
    what: string,
  ): Promise<boolean> => {
    if (lengthCompactions >= maxLengthCompactions) {
      log(
        JSON.stringify({
          type: 'error',
          reason: kind,
          message: `上下文压缩 ${maxLengthCompactions} 次后仍返回 length${what}，任务中途结束（没做完）`,
        }),
      );
      return false;
    }
    lengthCompactions += 1;
    agent.state.messages = agent.state.messages.slice(0, -1);
    sessionWriter.sync(agent.state.messages);
    try {
      const outcome = await compactor.compact(agent.state.messages, {
        force: true,
        aggressive: lengthCompactions,
      });
      if (!outcome) {
        log(
          JSON.stringify({
            type: 'error',
            reason: kind,
            message: `模型返回 length${what}，但历史里没有可压缩的早期轮次，无法重试`,
          }),
        );
        return false;
      }
      log(
        JSON.stringify({
          type: 'compaction',
          reason: kind,
          attempt: lengthCompactions,
          tokensBefore: outcome.tokensBefore,
          tokensAfter: outcome.tokensAfter,
          tokensEstimated: outcome.tokensEstimated,
          tokensReported: outcome.tokensReported,
          summarizedMessages: outcome.summarizedMessages,
          keptMessages: outcome.keptMessages,
          files: outcome.files.changed,
        }),
      );
      readCache.clear();
      return true;
    } catch (error) {
      log(
        JSON.stringify({
          type: 'error',
          message: `被 length 截断后压缩重试失败：${error instanceof Error ? error.message : String(error)}`,
        }),
      );
      return false;
    }
  };

  // 上游报「上下文超长」后的兜底：删掉那条纯报错的回复，把早期轮次压成摘要，由调用方原样重发一次。
  // 不看阈值直接压（force: true）——上游已经说了塞不下，这轮只有压掉一批才可能过。
  const compactAfterOverflow = async (errorText: string): Promise<boolean> => {
    agent.state.messages = agent.state.messages.slice(0, -1);
    sessionWriter.sync(agent.state.messages);
    try {
      const outcome = await compactor.compact(agent.state.messages, {
        force: true,
        aggressive: 1,
      });
      if (!outcome) {
        log(
          JSON.stringify({
            type: 'error',
            reason: 'context-overflow',
            message: errorText,
          }),
        );
        return false;
      }
      log(
        JSON.stringify({
          type: 'compaction',
          reason: 'context-overflow',
          attempt: 1,
          tokensBefore: outcome.tokensBefore,
          tokensAfter: outcome.tokensAfter,
          tokensEstimated: outcome.tokensEstimated,
          tokensReported: outcome.tokensReported,
          summarizedMessages: outcome.summarizedMessages,
          keptMessages: outcome.keptMessages,
          files: outcome.files.changed,
        }),
      );
      // 压缩结果写回会话状态与文件：重发的是压缩后的历史，--resume 接着干也不会再把旧轮次堆回去。
      agent.state.messages = outcome.messages;
      sessionWriter.sync(agent.state.messages);
      readCache.clear();
      return true;
    } catch {
      log(
        JSON.stringify({
          type: 'error',
          reason: 'context-overflow',
          message: errorText,
        }),
      );
      return false;
    }
  };

  /**
   * 收尾命令（交回、报卡住、放回）：管道没回话、任务库忙时隔 5/15/45 秒用同一个请求号重发，
   * 任务中心按请求号只记一次，先前那条其实落了库的也不会记两遍。只发一次的话，任务中心一慢交回就丢，
   * 整件挂在「进行中」没人知道（2026-12-09 t1794、t1795、t1796 做完交不上，挂了 40 分钟才被看出来）。
   */
  const sendSettleCommand = async (
    action: string,
    input: Record<string, unknown>,
  ): Promise<TaskCommandResult> => {
    const requestId = randomUUID();
    for (let attempt = 0; ; attempt += 1) {
      const last = attempt >= SETTLE_RETRY_DELAYS_MS.length;
      try {
        const sent = await sendTaskCommand(action, 'dispatcher', input, requestId);
        if (sent.ok || last || !transientTaskError(sent.error)) return sent;
      } catch (error) {
        if (last) throw error;
        log(
          JSON.stringify({
            type: 'task_board',
            action,
            ok: false,
            retry: attempt + 1,
            error: error instanceof Error ? error.message : String(error),
          }),
        );
      }
      await sleepFn(SETTLE_RETRY_DELAYS_MS[attempt] ?? 0);
    }
  };

  /**
   * 收尾：回复里有「状态：做完／已完成／完成」就交回（改动清单按工作目录是共享主仓还是独立工作副本采集）；
   * 被关掉、请求超上限、上下文压不动、空闲超时满次数、空回复催满这些程序自己判出来的中断照旧放回队里（重派有意义）；
   * 其余「没做完／未完成」、没写状态行的都标卡住，等主助手看过会话再决定，不再马上放回队里。
   */
  const settleTask = async (): Promise<void> => {
    if (!taskStarted || taskSettled) return;
    // 这件已经不归本会话（别的会话先交了、又作废了、被放回队里了）：交回、卡住、放回都不发，只记一行。
    if (taskNoLongerOurs !== '') {
      taskSettled = true;
      log(
        JSON.stringify({ type: 'stopped', reason: `${TASK_NOT_OURS_PREFIX}${taskNoLongerOurs}` }),
      );
      return;
    }
    const reply = lastAssistantText(agent.state.messages);
    // 行首（可带空白、全角空格、#、*）的 status（不分大小写）先换成「状态」，
    // 让 Status、**Status**: 这些写法和「状态：」一样被下面的状态行识别。
    const lines = reply
      .split(/\r?\n/u)
      .map((line) => line.replace(/^([\s\u3000#*]*)status/iu, '$1状态'));
    // 状态行抽取抽成纯函数，和主循环「没写状态行先催」共用一套写法。
    const statusLine = extractStatusLine(reply);
    const firstLine = lines.map((line) => line.trim()).find((line) => line !== '') ?? '';
    const finished = /^状态\**[：:]\s*(?:做完|已完成|完成)/u.test(statusLine);
    // 交回、卡住、放回重派怎么选：判定抽成纯函数（见 empty-giveup.ts），空回复催满也归程序判出的中断放回重派。
    const decision = decideSettle({
      finished,
      statusLine,
      firstLine,
      unfinishedReason:
        /^状态\**[：:]\s*(?:没做完|未完成)[：:]\s*(.+)$/u.exec(statusLine)?.[1]?.trim() ?? null,
      replyPreview: reply.slice(0, 200),
      stoppedByBudget,
      stoppedByCompaction,
      stoppedByIdleTimeout,
      stoppedBySuperior,
      stoppedByEmptyReply,
      emptyReplyModel,
      idleTimeoutReason: IDLE_TIMEOUT_REQUEUE_REASON,
      superiorStopReason,
      modelGiveUpText:
        modelGiveUp === undefined ? null : modelGiveUpReason(modelGiveUp.kind, modelGiveUp.error),
    });
    let action: 'submit' | 'requeue' | 'stuck';
    let input: Record<string, unknown>;
    if (decision.action === 'requeue') {
      action = 'requeue';
      input = { reason: decision.reason };
    } else if (decision.action === 'submit') {
      action = 'submit';
      // 改了哪些文件、交在哪个提交上：独立工作副本按 git 读，共享主仓只报本会话写文件类工具写过的。
      // 交回正文里明写的提交号一并交上：只交状态行时任务中心看不到它，会按「做完却没写提交号」退回。
      const namedCommits = commitsNamedIn(reply);
      input = {
        summary: decision.summary,
        ...(await collectChangesOf(gitRun, {
          cwd,
          baseCommit: taskBaseCommit,
          sessionFiles: sessionWrittenFiles,
          namedCommits,
        })),
        ...(namedCommits.length === 0 ? {} : { commitNote: `提交号：${namedCommits.join(' ')}` }),
        ...(workspaceFallback === '' ? {} : { workspaceNote: workspaceFallback }),
      };
    } else {
      action = 'stuck';
      input = { reason: decision.reason };
    }
    // 交回命令发出去到回话之间算「正在交回」：这期间收到关停不再重复发命令。
    taskSettling = true;
    try {
      const sent = await sendSettleCommand(action, input);
      if (action === 'submit' && !sent.ok) {
        // 需求改过了：任务中心已把 claim.version 对齐新版、状态仍在做，留给派满风按版本差补派新会话。
        // 这里不判卡住，会话照常收尾；标成卡住反而会让派满风把补派挡死。
        if (sent.error.includes('需求改过了')) {
          log('需求改过了，留给派活按新版本补派');
          taskSettled = true;
        } else {
          // 别的退回（改了写范围以外的文件等）：任务中心没接，别当成已收尾挂着不动，
          // 改标卡住，把退回原因和交回摘要一起交出去让调度看；标卡住也不成才落 finally 放回队里。
          const reason = `交回被退回：${sent.error === '' ? '任务中心没给原因' : sent.error}；交回摘要：${statusLine}`;
          const fallback = await sendSettleCommand('stuck', { reason });
          taskSettled = fallback.ok;
        }
      } else {
        // 风应用不认这个动作、命令根本没发出去：留给 finally 按「会话中断」放回队里；
        // 任务中心回话收了、或回了不收，都算收尾完毕。
        taskSettled = !isTaskActionRefused(sent);
      }
    } catch (error) {
      // 桥出错（库被占、读不出来），重发几次也没成：留给 finally 收尾，别让这件一直挂在做上。
      // 做完了的记下交回摘要：finally 标卡住带上它，主助手看了就能验收，不会被当成中断放回队里重做一遍。
      if (action === 'submit') unsentSubmitSummary = statusLine;
      log(
        JSON.stringify({
          type: 'task_board',
          action,
          ok: false,
          error: error instanceof Error ? error.message : String(error),
        }),
      );
    } finally {
      taskSettling = false;
    }
  };

  try {
    // 会话起来了再把这一轮挂上去：标成在做；被别人占着等就报原因不开工（退出码非 0）。
    // 放在 try 里，是为了后面任何一步出事都由 finally 把它放回队里。
    if (taskId !== undefined && taskBridge !== undefined) {
      // 开工登记固定用一个请求号：30 秒没回时用它原样重发一次，任务中心认得出是同一件；
      // 一直没回就退出前放回队里，别留 4 小时没人做的占用。
      const startRequestId = randomUUID();
      let start: TaskCommandResult = { ok: false, error: '' };
      for (let attempt = 0; attempt < START_ATTEMPTS; attempt += 1) {
        try {
          start = await sendTaskCommand(
            'startBySelf',
            'scheduler',
            { who: taskWho, sessionId },
            startRequestId,
          );
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          log(
            JSON.stringify({
              type: 'task_board',
              action: 'startBySelf',
              ok: false,
              error: `${message}；用同一请求号重发开工登记`,
            }),
          );
          // 管道 30 秒没回：任务中心可能已记成本会话在做，照原请求号再发一次认同一件。
          try {
            start = await sendTaskCommand(
              'startBySelf',
              'scheduler',
              { who: taskWho, sessionId },
              startRequestId,
            );
          } catch (retryError) {
            // 重发还没回：退出前放回队里，别把这件挂成 4 小时没人做。
            const retryMessage =
              retryError instanceof Error ? retryError.message : String(retryError);
            log(
              JSON.stringify({
                type: 'task_board',
                action: 'startBySelf',
                ok: false,
                error: `开工登记超时：${retryMessage}；同一请求号重发仍没回，退出前放回队里`,
              }),
            );
            try {
              await sendTaskCommand('requeue', 'dispatcher', { reason: '开工登记超时' });
            } catch {
              // 桥也不通了：上面已记一行，这里不再盖掉。
            }
            return 1;
          }
        }
        if (start.ok || attempt === START_ATTEMPTS - 1 || !transientTaskError(start.error)) break;
        // 任务库这会儿忙（别处刚改过、写盘没存进）不是真领不到：等半拍再发同一件事，
        // 别让这一轮白开、那件一直挂在排队中没人做。
        await new Promise<void>((resolve) => {
          const timer = setTimeout(resolve, START_RETRY_MS * (attempt + 1));
          timer.unref?.();
        });
      }
      if (!start.ok) {
        // 任务中心回话不收（被别人占着这类）：照旧报原因不开工。
        // 风应用不认这个动作（版本旧）：这一轮不挂任务中心，照常开工，收尾只留在会话记录里。
        if (!isTaskActionRefused(start)) return 1;
      } else {
        taskStarted = true;
        startHeartbeat();
        // 自领改码件默认在任务的仓库目录干活和提交：会话在备副本之前就已起在仓库目录，
        // 派活提示和任务卡里的仓库也写那里，只在 cwd/gitRun 换成副本会让模型照旧在仓库目录提交，
        // 交回却按副本算改动，任务中心记的提交号和改动文件全错、副本白建（t2168）。
        // 要试副本就在起命令行前设 FENG_CLI_WORKTREE=1；拿不到副本就照旧在原目录做，交回里写明。
        // 只读件、没写范围、没仓库的件也不建副本。
        const claimed = start.task;
        const codeTask =
          isRecord(claimed) &&
          claimed['readOnly'] !== true &&
          typeof claimed['repoPath'] === 'string' &&
          claimed['repoPath'] !== '' &&
          Array.isArray(claimed['writeScope']) &&
          claimed['writeScope'].length > 0;
        if (codeTask && isRecord(claimed) && env['FENG_CLI_WORKTREE'] === '1') {
          let preparedPath: string | undefined;
          try {
            if (deps.prepareWorkspace !== undefined) {
              const prepared = await deps.prepareWorkspace(taskId, claimed);
              preparedPath =
                typeof prepared?.path === 'string' && prepared.path !== ''
                  ? prepared.path
                  : typeof prepared?.cwd === 'string' && prepared.cwd !== ''
                    ? prepared.cwd
                    : undefined;
            } else {
              preparedPath = await sendWorkspaceCommand();
            }
          } catch (error) {
            log(
              JSON.stringify({
                type: 'task_board',
                action: 'prepareWorkspace',
                ok: false,
                error: error instanceof Error ? error.message : String(error),
              }),
            );
          }
          if (preparedPath !== undefined) {
            cwd = preparedPath;
            gitRun = deps.gitRun ?? makeGitRunner(cwd);
            log(JSON.stringify({ type: 'task_board', action: 'prepareWorkspace', ok: true, cwd }));
          } else {
            workspaceFallback = '没拿到工作副本，照旧在原目录做';
            log(
              JSON.stringify({
                type: 'task_board',
                action: 'prepareWorkspace',
                ok: false,
                error: workspaceFallback,
              }),
            );
          }
        }
        // 记下开工时的提交号：交回时按它算这次改了哪些文件，不信模型自己报的。
        try {
          const base = (await gitRun(['rev-parse', 'HEAD']))?.trim();
          taskBaseCommit = base === undefined || base === '' ? undefined : base;
        } catch {
          taskBaseCommit = undefined;
        }
      }
    }
    await promptAgent(args.task);
    for (;;) {
      // 心跳回执说这件已经不归本会话：不再发模型请求，交给收尾记一行退出。
      if (taskNoLongerOurs !== '') break;
      if (stoppedBySuperior) {
        failed = true;
        break;
      }
      // 复读预警挂起：快心跳继续收上级指令，这里停着等 continue / stop_session。
      if (repeatSuspended) {
        await waitForRepeatDecision();
        if (stoppedBySuperior) {
          failed = true;
          break;
        }
        repeatSuspended = false;
        repeatDecisionPending = false;
        await promptAgent(`上级已放行：${repeatReason}。请换一种做法继续，禁止原样重跑。`);
        continue;
      }
      if (stoppedByRepeat || stoppedByBudget) {
        failed = true;
        break;
      }
      const last = agent.state.messages.at(-1);
      // 上游明确回「上下文超长」：压一次早期轮次再原样重发；同一轮再超长就把原错误报出来，不当成功。
      const overflow = overflowErrorOf(
        last,
        agent.state.messages,
        compactionThreshold(compactionSettings),
      );
      if (overflow !== undefined) {
        if (overflowCompacted) {
          log(
            JSON.stringify({
              type: 'error',
              reason: 'context-overflow',
              message: originalOverflowError,
            }),
          );
          stoppedByCompaction = true;
          failed = true;
          break;
        }
        const compacted = await compactAfterOverflow(overflow);
        if (!compacted) {
          stoppedByCompaction = true;
          failed = true;
          break;
        }
        overflowCompacted = true;
        originalOverflowError = overflow;
        await promptAgent(OVERFLOW_CONTINUE);
        continue;
      }
      // 这一轮不是超长错误（比如刚压完重发已经通过），下次真超长就重新给一次机会。
      overflowCompacted = false;
      if (isLengthEmptyReply(last)) {
        const compacted = await compactAfterLength('length-empty', ' 且没有正文');
        if (!compacted) {
          stoppedByCompaction = true;
          failed = true;
          break;
        }
        await promptAgent();
        continue;
      }
      // length 但吐了少量输出：上下文塞满了，正文是半截（现场输出 418 token）。
      // 压一次再重试这一轮，不把半截当收工；次数用完按出错结束。
      if (isLengthTruncatedReply(last)) {
        const output = outputTokensOf(last);
        const compacted = await compactAfterLength(
          'length-truncated',
          `（输出只有 ${output} token，正文是半截）`,
        );
        if (!compacted) {
          stoppedByCompaction = true;
          failed = true;
          break;
        }
        await promptAgent();
        continue;
      }
      // 这一轮不是 length 截断：主循环认定这轮正常收尾，length 截断的连续计数清零，下回再截断重新给满两次机会。
      lengthCompactions = 0;
      // 流里被判正文复读、请求被中断：转成重发，不计入空回复，也不算完成。
      if (isRepeatInterrupt(last)) {
        if (!(await handleRepeatInterrupt())) {
          failed = true;
          break;
        }
        continue;
      }
      // 中途断了、或看门狗超时但已吐出半截正文：不当成正常收尾，交给 planTurn 催一句接着说完。
      const turnKind = last?.role === 'assistant' ? classifyTurn(last) : undefined;
      const halfDone =
        turnKind === 'interrupted' || (turnKind === 'aborted' && hasAssistantOutput(last));
      // 收尾复核：正文和思考整段拿出来再看一遍，模型把复读句直接写成正文时也拦得住。
      if (last?.role === 'assistant' && hasAssistantOutput(last) && !halfDone) {
        const repeat = repeatOfMessage(last);
        if (repeat) {
          lastRepeatHit = repeat;
          if (!(await handleRepeatInterrupt())) {
            failed = true;
            break;
          }
          continue;
        }
        // 没写状态行先催：成员只回一段普通文字就停时别马上收尾记卡住，催它接着做或补交回；
        // 最多两次，催满还这样就照常收尾，由 settleTask 记卡住。
        if (taskStarted && !hasToolCall(last) && extractStatusLine(assistantText(last)) === '') {
          if (statusLineNudges < STATUS_LINE_NUDGE_LIMIT) {
            statusLineNudges += 1;
            log(JSON.stringify({ type: 'nudge', reason: '没写状态行' }));
            await promptAgent(STATUS_LINE_NUDGE);
            continue;
          }
          resetConsecutive(counters);
          break;
        }
        // 早停判定：这轮没调工具、正文只说了下一步打算（「我先」「接下来」「让我」这类开头、没交代结果），
        // 或交回是「状态：没做完、打算接着做」；追加用户消息让它直接动手；最多补两次，补满还这样就照常结束并在结果里标明。
        if (!hasToolCall(last)) {
          const body = assistantText(last);
          if (
            isIntentOnlyReply(body) ||
            isUnfinishedReport(body) ||
            ENGLISH_PLAN_OPENERS.test(body)
          ) {
            if (intentOnlyNudges < INTENT_ONLY_NUDGE_LIMIT) {
              intentOnlyNudges += 1;
              log(
                JSON.stringify({
                  type: 'intent_only_nudge',
                  reason: '只说了下一步打算，还没动手',
                  attempt: intentOnlyNudges,
                  limit: INTENT_ONLY_NUDGE_LIMIT,
                  原回复: body.slice(0, 80),
                }),
              );
              await promptAgent(INTENT_ONLY_NUDGE);
              continue;
            }
            // 补满两次还只说打算：照常结束，但在结果里标明，方便回看是哪一轮停的。
            log(
              JSON.stringify({
                type: 'intent_only_stop',
                reason: '补满两次仍只谈打算，照常结束',
                nudges: intentOnlyNudges,
                原回复: body.slice(0, 80),
              }),
            );
          } else {
            // 正常回复（含正式报告）不算连续只谈打算，计数清零。
            intentOnlyNudges = 0;
          }
        } else {
          // 这轮调了工具，说明已经动手，连续计数清零。
          intentOnlyNudges = 0;
        }
        // 收尾催写中文报告：这轮没调工具、正文不像正式报告时，照空回复催促的写法追加用户消息再跑一轮。
        if (!reportNudged && !hasToolCall(last)) {
          const body = assistantText(last);
          if (looksLikeDraftReport(body)) {
            reportNudged = true;
            log(
              JSON.stringify({
                type: 'report_nudge',
                reason: '最后回复不像正式报告',
                原回复: body.slice(0, 80),
              }),
            );
            await promptAgent(REPORT_NUDGE);
            continue;
          }
        }
        resetConsecutive(counters);
        break;
      }
      if (last?.role !== 'assistant') {
        resetConsecutive(counters);
        break;
      }

      const action = planTurn(last, counters);
      if (action.kind === 'progress') {
        resetConsecutive(counters);
        break;
      }
      if (action.kind === 'give-up') {
        if (
          action.reason === 'quota-exhausted' ||
          action.reason === 'unreachable' ||
          action.reason === 'rate-limited'
        ) {
          const error = (last as { errorMessage?: string }).errorMessage ?? '';
          modelGiveUp = { kind: action.reason, error };
          log(
            JSON.stringify({
              type: 'error',
              reason: action.reason,
              message: modelGiveUpReason(modelGiveUp.kind, error),
            }),
          );
        } else if (action.reason === 'total-limit') {
          // 空回复重试和催促都用满：程序自己判出来的中断，收尾照中断放回队里重派，原因写明哪个模型连着回空。
          stopByEmptyReplyGiveUp(last, '空回复太多，达到整次运行重试上限');
        } else if (action.reason === 'nudge-limit' && classifyTurn(last) === 'aborted') {
          // 空闲超时催促的次数用满：这一件整件停下，但仍是程序自己判出来的中断，收尾按中断放回队里。
          stoppedByIdleTimeout = true;
          log(
            JSON.stringify({
              type: 'error',
              reason: 'idle-timeout',
              message: `${IDLE_TIMEOUT_REQUEUE_REASON}：空闲超时催促满次数，这一件整件停下，放回队里重派`,
            }),
          );
        } else if (action.reason === 'nudge-limit' && classifyTurn(last) === 'empty-reply') {
          // 空回复催满次数：同样按程序判出的中断收尾放回队里重派，不记「交回没写状态行」。
          stopByEmptyReplyGiveUp(last, '空回复催促满次数');
        }
        failed = true;
        break;
      }

      if (action.kind === 'retry') {
        if (action.reason === 'rate-limited') {
          // 429 / 5xx：按 retry-after 先等够再发，不再立刻原样重发白烧额度。
          const waitMs = action.waitMs ?? 0;
          log(
            JSON.stringify({
              type: 'retry',
              reason: '限流或服务端出错，按 retry-after 等一等再重试',
              等待毫秒: waitMs,
            }),
          );
          removeTrailingEmptyReply();
          if (waitMs > 0) await sleepFn(waitMs);
        } else {
          // 上游一时抽风时立刻原样重发多半还是空：按连着第几次退避一下再发。
          const backoffMs = emptyReplyBackoffMs(counters.consecutive);
          log(
            JSON.stringify({
              type: 'retry',
              reason: '空回复，去掉后原样重试',
              等待毫秒: backoffMs,
            }),
          );
          removeTrailingEmptyReply();
          if (backoffMs > 0) await sleepFn(backoffMs);
        }
        // 去掉失败消息后，上下文末尾是原任务或工具结果，continue 即再请求一次。
        await promptAgent();
        continue;
      }

      const reason =
        action.reason === 'reasoning-budget'
          ? '上一轮思考用光了输出额度'
          : action.reason === 'aborted'
            ? '请求超时，没有收到任何流事件'
            : action.reason === 'interrupted'
              ? '回复中途断了，已吐出半截正文'
              : '上一条是空回复';
      const nudgeText =
        action.reason === 'empty-reply' || action.reason === 'reasoning-budget'
          ? EMPTY_FINAL_NUDGE
          : action.text;
      const nudgeBackoffMs =
        action.reason === 'empty-reply' ? emptyReplyBackoffMs(counters.consecutive) : 0;
      log(
        JSON.stringify(
          nudgeBackoffMs > 0
            ? { type: 'nudge', reason, 等待毫秒: nudgeBackoffMs }
            : { type: 'nudge', reason },
        ),
      );
      if (action.reason === 'empty-reply') removeTrailingEmptyReply();
      if (nudgeBackoffMs > 0) await sleepFn(nudgeBackoffMs);
      if (
        typeof nudgeText === 'string' &&
        action.reason === 'empty-reply' &&
        lastUserTextIs(nudgeText)
      ) {
        // 空回删掉后末尾正是上一条同文催促：再追加一条只会让历史里排两条一样的催促，
        // 模型不会因重复催促多回一句。沿用原句续跑即可。
        log(
          JSON.stringify({
            type: 'nudge_skip',
            reason: '上一条已是同一句催促，不再追加',
            催促: nudgeText,
          }),
        );
        await promptAgent();
      } else {
        await promptAgent(nudgeText);
      }
    }
    await settleTask();
  } catch (error) {
    failed = true;
    log(
      JSON.stringify({
        type: 'error',
        message: error instanceof Error ? error.message : String(error),
      }),
    );
  } finally {
    stopHeartbeat();
    // 起过活却没走到收尾（异常、被掐）：放回队里，别让这件一直挂在做上。已不归本会话的不放回。
    if (taskStarted && !taskSettled && taskNoLongerOurs === '') {
      try {
        const sent =
          unsentSubmitSummary === ''
            ? await sendSettleCommand('requeue', { reason: '会话中断' })
            : await sendSettleCommand('stuck', {
                reason: `做完了但交回没交上（任务中心没回话），请看交回和提交后验收：${unsentSubmitSummary}`,
              });
        // 交回、卡住、放回全被风应用拒了：这件的结果只留在会话记录里。
        if (!sent.ok)
          log(
            JSON.stringify({
              type: 'task_board',
              action: 'settle',
              ok: false,
              error: TASK_SETTLE_ONLY_IN_SESSION,
            }),
          );
      } catch {
        // 桥也不通了：错误已经记过一行，这里不再盖掉原来的异常。
      }
    }
    // 信号监听摘掉：跑完还留着的话，后面接着跑的代码会莫名其妙被退掉。
    for (const { signal, handler } of shutdownHandlers) signalSource.off(signal, handler);
    // 命令工具留在后台的子进程树一并结束，进程退出后不留孤儿。
    stopDetachedChildren();
    // 兜底对齐；正常路径每条消息已经落盘了。
    sessionWriter.sync(agent.state.messages);
    await mcp.close();
    // 自己开的那根管道用完就关，别留着连接把进程挂住。
    if (ownTaskBridge) taskBridge?.close?.();
  }

  return failed ? 1 : 0;
}

/** 跑一条 git 命令的上限：工作目录卡住（锁文件、网络盘）也别把交回拖住，超时按读不到算、留空。 */
const GIT_TIMEOUT_MS = 5_000;

/** 照工作目录真跑一次 git：另起一条子进程，读不到（没装 git、不是仓库、超时）就交回 undefined。 */
function makeGitRunner(cwd: string): GitRunner {
  return (args) =>
    new Promise((resolve) => {
      execFile(
        'git',
        ['-C', cwd, ...args],
        {
          encoding: 'utf8',
          maxBuffer: 4 * 1024 * 1024,
          windowsHide: true,
          timeout: GIT_TIMEOUT_MS,
        },
        (error, stdout) => {
          resolve(error === null ? stdout : undefined);
        },
      );
    });
}

/** git 给带空格、非 ASCII 的路径加双引号；去掉引号，路径统一用正斜杠。 */
function unquotePath(path: string): string | undefined {
  let text = path.trim();
  if (text.length >= 2 && text.startsWith('"') && text.endsWith('"')) text = text.slice(1, -1);
  return text === '' ? undefined : text.replace(/\\/gu, '/');
}

/** 从 `git status --porcelain` 的一行里拆出路径：去掉状态列，改名的取箭头后面那个。 */
function statusLinePath(line: string): string | undefined {
  const rest = line.slice(3).trim();
  if (rest === '') return undefined;
  const arrow = rest.lastIndexOf(' -> ');
  return unquotePath(arrow === -1 ? rest : rest.slice(arrow + 4));
}

/**
 * Windows 上系统临时目录自带 8.3 短名（ADMINI~1），磁盘上的实际写法和 os.tmpdir() 字面量不同；
 * realpath.native 把两种写法归一成同一份长路径，命令行交回就按它认临时目录。
 */
function realpathForChangeList(target: string): string {
  try {
    return realpathSync.native(target);
  } catch {
    // 文件可能还没落盘（编辑失败、工具被拒）：父目录在就归一父目录，短名照样展开成长名。
    try {
      return join(realpathSync.native(dirname(target)), basename(target));
    } catch {
      return resolve(target);
    }
  }
}

/** 这个绝对路径是否落在系统临时目录里（含 8.3 短名写法）；临时目录本身也算。 */
function isUnderTempDir(absolutePath: string): boolean {
  const tempRoot = realpathForChangeList(tmpdir());
  const target = realpathForChangeList(resolve(absolutePath));
  const rel = relative(tempRoot, target);
  return rel === '' || (!rel.startsWith(`..${sep}`) && rel !== '..' && !isAbsolute(rel));
}

/** 写文件、改文件这两个工具的参数名都是 path：照工作目录转成相对路径，正斜杠。 */
function writtenPathOf(toolName: string, args: unknown, cwd: string): string | undefined {
  if (toolName !== 'write' && toolName !== 'edit') return undefined;
  if (typeof args !== 'object' || args === null) return undefined;
  const raw = (args as { path?: unknown }).path;
  if (typeof raw !== 'string' || raw.trim() === '') return undefined;
  const absolutePath = resolve(cwd, raw.trim());
  // 工作目录本身就在系统临时目录里时，临时目录不是「仓库外」，相对 cwd 的写入照常算改动；
  // 只有工作目录在别处、文件写进系统临时目录的调试脚本才丢掉，免得交回被判成写范围外。
  if (!isUnderTempDir(cwd) && isUnderTempDir(absolutePath)) return undefined;
  const rel = relative(cwd, absolutePath).replace(/\\/gu, '/');
  if (rel === '' || rel === '.') return undefined;
  return rel;
}

/**
 * 工作目录是不是独立工作副本（linked worktree）：两个 git 目录按工作目录解析成绝对路径后不同就是；
 * 读不出来（没装 git、不是仓库）按共享主仓算。
 */
async function isLinkedWorktree(run: GitRunner, cwd: string): Promise<boolean> {
  let gitDir: string;
  let commonDir: string;
  try {
    gitDir = (await run(['rev-parse', '--git-dir']))?.trim() ?? '';
    commonDir = (await run(['rev-parse', '--git-common-dir']))?.trim() ?? '';
  } catch {
    return false;
  }
  if (gitDir === '' || commonDir === '') return false;
  const of = (path: string): string => resolve(cwd, path).replace(/\\/gu, '/');
  const left = of(gitDir);
  const right = of(commonDir);
  return process.platform === 'win32' ? left.toLowerCase() !== right.toLowerCase() : left !== right;
}

/**
 * 读工作目录当前的提交号和分支名：验收照着看这件落在哪个提交、哪条分支上；
 * 117 件交回查不出改了什么，就是这两项一直空着。读不到（没装 git、不是仓库、超时）就空着，不拦交回。
 */
async function headAndBranchOf(run: GitRunner): Promise<{ commit?: string; branch?: string }> {
  let head: string | undefined;
  let branch: string | undefined;
  try {
    [head, branch] = await Promise.all([
      run(['rev-parse', 'HEAD']),
      run(['rev-parse', '--abbrev-ref', 'HEAD']),
    ]);
  } catch {
    return {};
  }
  const commit = head?.trim() ?? '';
  const name = branch?.trim() ?? '';
  return {
    ...(commit === '' ? {} : { commit }),
    // 分离头指针时 git 回的是 HEAD，不算分支名。
    ...(name === '' || name === 'HEAD' ? {} : { branch: name }),
  };
}

/**
 * 交回正文里明写的提交号：「提交号：db2bd35」「提交 db2bd35」「commit db2bd35…」这类写法紧跟的那串十六进制。
 * 共享主仓里用命令行写的文件不进会话写文件清单，收不到提交号，任务中心就按「做完却没写提交号」退回，
 * 那时会话已经结束、没人重交，件一直挂在进行中（2026-12-09 t1823 交回写了「提交号：db2bd35」也被这样退回）。
 * 「提交号：无」这类没跟编号的不算。
 */
export function commitsNamedIn(reply: string): string[] {
  const found = new Set<string>();
  for (const match of reply.matchAll(
    /(?:提交号|提交|commit)\s*[：:]?\s*`?([0-9a-f]{7,40})(?![0-9a-z])/giu,
  )) {
    const hash = (match[1] ?? '').toLowerCase();
    if (hash !== '') found.add(hash);
  }
  return [...found];
}

/**
 * 交回前采集这次改了什么、交在哪个提交上。
 * 工作目录是独立工作副本时按 git 读：开工时的提交号到现在的提交、以及工作区里还没提交的改动。
 * 共享主仓里这些读出来混着别的成员没提交的改动和别人的提交，一件就整件被退回，只报本会话写文件类工具写过的路径；
 * 提交号和分支照样填，验收靠它们看这件落在哪个提交上。
 * 只读件（本会话没写过文件）不带提交号和分支：那些提交不是它改的。读不到 git 就回空清单，不影响交回。
 */
async function collectChangesOf(
  run: GitRunner,
  options: {
    cwd: string;
    baseCommit: string | undefined;
    sessionFiles: Iterable<string>;
    namedCommits?: readonly string[];
  },
): Promise<{ changedFiles: string[]; commit?: string; branch?: string }> {
  const sessionFiles = [...new Set(options.sessionFiles)].sort();
  if (!(await isLinkedWorktree(run, options.cwd))) {
    // 共享主仓的 HEAD 可能是别的成员刚提交的：交回里明写了自己的提交号就按它报，不拿 HEAD 顶。
    const named = options.namedCommits?.[0];
    if (named !== undefined) {
      const { branch } = await headAndBranchOf(run);
      return {
        changedFiles: sessionFiles,
        commit: named,
        ...(branch === undefined ? {} : { branch }),
      };
    }
    if (sessionFiles.length === 0) return { changedFiles: [] };
    return { changedFiles: sessionFiles, ...(await headAndBranchOf(run)) };
  }
  const baseCommit = options.baseCommit;
  const headAndBranch = await headAndBranchOf(run);
  const { commit } = headAndBranch;
  const files = new Set<string>();
  if (baseCommit !== undefined && commit !== undefined && baseCommit !== commit) {
    const diff = await run(['diff', '--name-only', `${baseCommit}..${commit}`]);
    for (const line of (diff ?? '').split(/\r?\n/u)) {
      const path = line.trim() === '' ? undefined : unquotePath(line);
      if (path !== undefined) files.add(path);
    }
  }
  const status = await run(['status', '--porcelain', '--untracked-files=all']);
  for (const line of (status ?? '').split(/\r?\n/u)) {
    if (line.trim() === '') continue;
    const path = statusLinePath(line);
    if (path !== undefined) files.add(path);
  }
  return { changedFiles: [...files].sort(), ...headAndBranch };
}

/** 程序根目录有任一份 MCP 配置就读：先 MCP服务器.json，再并上 Magpie 写的那份；读坏了只记一行、不拦任务。 */
function readMcpConfigOrSkip(log: (line: string) => void): McpConfig | undefined {
  if (!existsSync(MCP_CONFIG_FILE) && !existsSync(MAGPIE_MCP_FILE)) return undefined;
  try {
    return loadMcpConfig(MCP_CONFIG_FILE, MAGPIE_MCP_FILE, log);
  } catch (error) {
    log(
      JSON.stringify({
        type: 'mcp_warning',
        message: `MCP服务器.json 读不了，这次不接 MCP：${error instanceof Error ? error.message : String(error)}`,
      }),
    );
    return undefined;
  }
}

/** 派活交来的服务器清单读坏了只记一行、这次不接，不拦任务；清单里有令牌，原文不进日志。 */
function readExtraMcpServersOrSkip(log: (line: string) => void): McpServerConfig[] {
  try {
    return parseMcpServersEnv(process.env[MCP_SERVERS_ENV]);
  } catch (error) {
    log(
      JSON.stringify({
        type: 'mcp_warning',
        message: `${MCP_SERVERS_ENV} 读不了，派活交来的 MCP 这次不接：${error instanceof Error ? error.message : String(error)}`,
      }),
    );
    return [];
  }
}

/** 任务文字写「-」时从标准输入读到结尾。 */
async function readStdinText(): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) {
    chunks.push(typeof chunk === 'string' ? Buffer.from(chunk) : (chunk as Buffer));
  }
  return Buffer.concat(chunks).toString('utf8');
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  // 看版本和自检不读设置：自检自己查设置读不读得到，读不到要报出来而不是直接崩。
  const noTask = args.version === true || args.selfCheck === true;
  if (!noTask && args.task === '-') args.task = await readStdinText();
  const loadedSettings = noTask
    ? undefined
    : (JSON.parse(readFileSync(join(FENG_HOME, '设置.json'), 'utf8')) as Settings);
  const settings = loadedSettings
    ? applyModelEnvironment(loadedSettings, process.env).settings
    : undefined;
  const log = (line: string) => console.log(line);
  const mcpConfig = noTask ? undefined : readMcpConfigOrSkip(log);
  const extraMcpServers = noTask ? [] : readExtraMcpServersOrSkip(log);
  process.exitCode = await runCli(args, {
    ...(settings ? { settings } : {}),
    loadSystemPrompt: () => loadSystemPrompt(FENG_HOME),
    ...(mcpConfig ? { mcpConfig } : {}),
    ...(extraMcpServers.length > 0 ? { extraMcpServers } : {}),
  });
}

main().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : String(error);
  console.log(
    JSON.stringify({
      type: 'error',
      message: redactSecretText(
        message,
        [process.env[FENG_MODEL_ENV.apiKey]].filter((value) => value),
      ),
    }),
  );
  process.exitCode = 1;
});
