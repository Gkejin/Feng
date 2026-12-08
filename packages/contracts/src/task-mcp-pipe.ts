import {
  TASK_MCP_PROTOCOL,
  explainTaskMcpCommand,
  isTaskMcpGeminiCommand,
  isTaskMcpKnowledgeCommand,
  taskMcpPipeName,
  type TaskMcpGeminiCommand,
  type TaskMcpKnowledgeCommand,
} from './mcp-bridge.js';
import { DISPATCH_NOTICE_KINDS, type DispatchNoticeKind } from './m9.js';

/** 一条管道消息最多多少字节；超了当场断开，不在内存里攒。 */
export const TASK_MCP_MESSAGE_MAX_BYTES = 1024 * 1024;

/** 管道名可以按环境变量改：端到端测试各给一个，免得测试里的风和用户正开着的风抢。 */
export const TASK_MCP_PIPE_ENV = 'FENG_MCP_PIPE';

/**
 * 数据文件夹的指纹：同一个文件夹永远算出同一个，不同文件夹算出不同的。
 * 路径写法不同（斜杠、盘符大小写、末尾斜杠）也算同一个文件夹，免得同一份数据算出两条管道。
 */
export function dataRootFingerprint(dataRoot: string): string {
  const normalized = dataRoot.replace(/\\/g, '/').trim().replace(/\/+$/u, '');
  const isWindows = typeof process !== 'undefined' && process.platform === 'win32';
  return isWindows ? normalized.toLowerCase() : normalized;
}

/**
 * 管道名按主机、用户和数据文件夹算：同一台电脑上同一个数据文件夹里的风都用这一个；
 * 不同数据文件夹（端到端测试的临时目录、用户自己的数据目录）算出不同的管道名，
 * 测试里的基座就不会和用户正开着的风抢同一条管道（2026-12-02 查出来的）。
 * 名字不是凭据，不能单靠它授权（见 taskMcpPipeName 的说明）。
 */
export function taskMcpPipeNameForDataRoot(identity: string, dataRoot: string): string {
  return taskMcpPipeName(identity + '|' + dataRootFingerprint(dataRoot));
}

/**
 * 管道名默认按主机、用户和数据文件夹算；给了环境变量就用它。
 * 不知道数据文件夹时（老外壳那份不验令牌）退回只按主机和用户算的老名字。
 */
export function resolveTaskMcpPipePath(
  override: string | undefined,
  identity: string,
  dataRoot?: string,
): string {
  if (typeof override === 'string' && override !== '') return override;
  if (typeof dataRoot === 'string' && dataRoot !== '') {
    return taskMcpPipeNameForDataRoot(identity, dataRoot);
  }
  return taskMcpPipeName(identity);
}

/** 管道已经被别的后台占着：基座和外壳记同一行日志，别再说成「开好了」。 */
export function taskMcpPipeBusyNote(path: string): string {
  return `任务中心管道 ${path} 已有后台在用这个管道，这一趟不开管道。`;
}

/** 抢同一条管道时 Node 报的两种错都算「已被占用」：名字已经在、或者没权限建同名实例。 */
export function isTaskMcpPipeBusyError(error: unknown): boolean {
  if (typeof error !== 'object' || error === null) return false;
  const code = (error as Record<string, unknown>)['code'];
  return code === 'EADDRINUSE' || code === 'EACCES';
}

/** 基座写地址文件的目录和文件名，和 apps/base/src/data-dir.ts 一致。 */
export const BASE_RUNTIME_DIR_NAME = '运行';
export const BASE_RUNTIME_ADDRESS_FILE_NAME = '基座地址.json';

/** 数据文件夹/运行/基座地址.json：MCP 和命令行照它拿令牌。 */
export async function baseRuntimeAddressPath(dataRoot: string): Promise<string> {
  const path = await import('node:path');
  return path.join(dataRoot, BASE_RUNTIME_DIR_NAME, BASE_RUNTIME_ADDRESS_FILE_NAME);
}

/** 地址文件里的字段，和基座写下去的那份一致。 */
export interface BasePipeAddress {
  readonly port: number;
  readonly token: string;
  readonly pid: number;
  readonly version: string;
  readonly startedAt: string;
  /** 基座实际开的管道路径；老地址文件没有这个字段，读成 undefined。 */
  readonly pipe?: string | undefined;
}

/** 进程还活着没有；EPERM 只说明没权限发信号，也算活着。 */
export function isBaseProcessAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0 || typeof process === 'undefined') return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error: unknown) {
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
}

/** 读地址文件；文件不在、写了一半、字段不全都当没有。 */
export async function readBasePipeAddress(dataRoot: string): Promise<BasePipeAddress | null> {
  const { readFileSync } = await import('node:fs');
  const file = await baseRuntimeAddressPath(dataRoot);
  try {
    const parsed = JSON.parse(readFileSync(file, 'utf8')) as Partial<BasePipeAddress>;
    if (
      typeof parsed.port !== 'number' ||
      typeof parsed.token !== 'string' ||
      typeof parsed.pid !== 'number' ||
      typeof parsed.version !== 'string' ||
      typeof parsed.startedAt !== 'string'
    ) {
      return null;
    }
    return {
      port: parsed.port,
      token: parsed.token,
      pid: parsed.pid,
      version: parsed.version,
      startedAt: parsed.startedAt,
      pipe: typeof parsed.pipe === 'string' && parsed.pipe !== '' ? parsed.pipe : undefined,
    };
  } catch {
    return null;
  }
}

/**
 * 客户端连管道前先问地址文件：FENG_MCP_PIPE 最优先，其次是基座写下的实际管道，
 * 都没有才按数据文件夹算（兼容还没写 pipe 的老基座）。
 * 有的脚本没设 FENG_DATA_DIR，自己按老算法算会连到不存在的老管道、转去直写任务库，和开着的风打架。
 */
export async function clientTaskMcpPipePath(
  override: string | undefined,
  identity: string,
  dataRoot?: string,
): Promise<string> {
  if (typeof override === 'string' && override !== '') return override;
  if (typeof dataRoot === 'string' && dataRoot !== '') {
    const address = await readBasePipeAddress(dataRoot);
    if (address?.pipe !== undefined && address.pipe !== '') {
      // 地址文件是死了的基座留下的，pipe 指向它的旧管道：退回只按主机和用户算的名字，
      // 那才是已装版后台在听的管道，免得命令行和直写守卫连过去落空转直写。
      if (!isBaseProcessAlive(address.pid)) return taskMcpPipeName(identity);
      return address.pipe;
    }
  }
  return resolveTaskMcpPipePath(override, identity, dataRoot);
}

/** 拉起来的基座进程：这几个字段够判断存活和收尾停掉。 */
export interface SpawnedBaseProcess {
  readonly pid?: number | undefined;
  readonly exitCode?: number | null;
  kill(): unknown;
  unref?(): unknown;
}

export interface LaunchBaseOptions {
  readonly dataRoot: string;
  readonly pipePath: string | undefined;
  readonly repoRoot: string;
  readonly env: Record<string, string>;
}

export interface BasePipeAccess {
  readonly address: BasePipeAddress;
  /** 这一趟自己拉起的基座；地址文件本来就有效时是 null。 */
  readonly child: SpawnedBaseProcess | null;
  readonly started: boolean;
}

export interface EnsureBasePipeOptions {
  readonly dataRoot: string;
  readonly repoRoot?: string;
  readonly env?: NodeJS.ProcessEnv;
  readonly timeoutMs?: number;
  readonly launch?: (
    options: LaunchBaseOptions,
  ) => SpawnedBaseProcess | Promise<SpawnedBaseProcess>;
  readonly now?: () => number;
  readonly sleep?: (ms: number) => Promise<void>;
}

/** 开发态直接跑源码：和仓库里起基座的工具一样，用 esbuild 转一遍无扩展名的相对 import。 */
function baseBootstrapScript(mainTs: string, esbuildDir: string): string {
  return [
    "const fs = require('node:fs');",
    "const path = require('node:path');",
    "const Module = require('node:module');",
    'const { transformSync } = require(' + JSON.stringify(esbuildDir) + ');',
    'const resolveFilename = Module._resolveFilename;',
    'Module._resolveFilename = function (request, parent, isMain, options) {',
    '  try {',
    '    return resolveFilename.call(this, request, parent, isMain, options);',
    '  } catch (error) {',
    "    if (!request.startsWith('.') || parent === undefined || typeof parent.filename !== 'string') {",
    '      throw error;',
    '    }',
    '    const base = path.resolve(path.dirname(parent.filename), request);',
    "    for (const suffix of ['.ts', path.sep + 'index.ts']) {",
    '      if (fs.existsSync(base + suffix)) {',
    '        return base + suffix;',
    '      }',
    '    }',
    '    throw error;',
    '  }',
    '};',
    "require.extensions['.ts'] = function (module, filename) {",
    "  const { code } = transformSync(fs.readFileSync(filename, 'utf8'), {",
    "    loader: 'ts',",
    "    format: 'cjs',",
    "    target: 'node22',",
    '    sourcefile: filename,',
    '  });',
    '  module._compile(code, filename);',
    '};',
    'require(' + JSON.stringify(mainTs) + ');',
    '',
  ].join('\n');
}

/** 默认起法：当前 Node 起 apps/base 的入口，--standalone、detached、无窗口、stdio 忽略，不跟着调用方退出。 */
async function defaultLaunchBase(options: LaunchBaseOptions): Promise<SpawnedBaseProcess> {
  const { existsSync, mkdtempSync, writeFileSync } = await import('node:fs');
  const { spawn } = await import('node:child_process');
  const { tmpdir } = await import('node:os');
  const path = await import('node:path');
  const mainTs = path.join(options.repoRoot, 'apps', 'base', 'src', 'main.ts');
  const esbuildDir = path.join(options.repoRoot, 'node_modules', 'esbuild');
  let entry = path.join(options.repoRoot, 'apps', 'base', 'dist', 'main.js');
  if (existsSync(mainTs) && existsSync(path.join(esbuildDir, 'package.json'))) {
    const bootDir = mkdtempSync(path.join(tmpdir(), 'feng-base-launch-'));
    entry = path.join(bootDir, '启动.cjs');
    writeFileSync(entry, baseBootstrapScript(mainTs, esbuildDir), 'utf8');
  }
  const child = spawn(
    process.execPath,
    [
      entry,
      '--standalone',
      '--data-dir',
      options.dataRoot,
      '--settings-dir',
      path.join(options.dataRoot, '设置'),
      '--plugin-data-dir',
      path.join(options.dataRoot, '插件数据'),
      '--program-root',
      options.repoRoot,
    ],
    {
      cwd: options.repoRoot,
      env: options.env,
      detached: true,
      windowsHide: true,
      stdio: 'ignore',
    },
  );
  child.unref();
  return child;
}

/**
 * 连任务中心管道前先找基座：地址文件里 pid 活着就直接用它的令牌；
 * 没有或已经死了就自己拉一个 --standalone 基座，最多等 15 秒，等不到就返回 null，由调用方退回直写任务库。
 */
export async function ensureBasePipeAddress(
  options: EnsureBasePipeOptions,
): Promise<BasePipeAccess | null> {
  const timeoutMs = options.timeoutMs ?? 15_000;
  const now = options.now ?? Date.now;
  const sleep =
    options.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(options.env ?? process.env)) {
    if (typeof value === 'string') env[key] = value;
  }
  env['FENG_DATA_DIR'] = options.dataRoot;
  const repoRoot = options.repoRoot ?? process.cwd();
  const existing = await readBasePipeAddress(options.dataRoot);
  if (existing !== null && isBaseProcessAlive(existing.pid)) {
    return { address: existing, child: null, started: false };
  }
  // 开发时从源码派活不该在真数据文件夹上常驻一个开发版后台：设了就只连已有的，不拉起。
  if (env['FENG_NO_AUTOSTART'] === '1') return null;
  const launch = options.launch ?? defaultLaunchBase;
  const child = await launch({
    dataRoot: options.dataRoot,
    pipePath: env['FENG_MCP_PIPE'],
    repoRoot,
    env,
  });
  const deadline = now() + timeoutMs;
  while (now() < deadline) {
    if (typeof child.exitCode === 'number') break;
    const address = await readBasePipeAddress(options.dataRoot);
    if (address !== null && isBaseProcessAlive(address.pid)) {
      return { address, child, started: true };
    }
    await sleep(Math.min(100, Math.max(0, deadline - now())));
  }
  try {
    child.kill();
  } catch {
    // 拉不起来就别留一个半死的进程占着管道。
  }
  return null;
}

/** 管道这一头用得上的最小接口：net.Socket 设成 utf8 编码后直接传进来。 */
export interface TaskMcpPipeSocket {
  readonly destroyed: boolean;
  write(text: string): void;
  destroy(): void;
  on(event: 'data', listener: (chunk: string) => void): void;
  on(event: 'error', listener: () => void): void;
  /** 断开时把订阅摘掉；真的 net.Socket 本来就有这个事件。 */
  on(event: 'close', listener: () => void): void;
}

export interface TaskMcpPipeHandlers {
  /** 任务清单、派活、群消息这些插件命令。 */
  readonly sendCommand: (command: unknown) => Promise<unknown>;
  /** 搜索笔记、读原文：基座转给资料库插件。 */
  readonly knowledge?: ((command: TaskMcpKnowledgeCommand) => Promise<unknown>) | undefined;
  /** 交给 Gemini 网页版：只有外壳答得了。 */
  readonly gemini?: ((command: TaskMcpGeminiCommand) => Promise<unknown>) | undefined;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function writeLine(socket: TaskMcpPipeSocket, message: Record<string, unknown>): void {
  socket.write(`${JSON.stringify({ protocol: TASK_MCP_PROTOCOL, ...message })}\n`);
}

/** 任务中心推送的名字：有件变了（派出去了、交了、失败了），等的人收到就立刻去查，不用等下一拍。 */
export const TASK_MCP_PUSH_TASK_CHANGED = 'task_changed';

/** 派活通知推送的名字：派活插件提醒了，等任务中心的人收到就去查一趟。 */
export const TASK_MCP_PUSH_DISPATCH_NOTICE = 'dispatch_notice';

/** 服务端推给客户端的一帧：没有 id，不参与请求/应答配对。 */
export interface TaskMcpPushFrame {
  readonly protocol: string;
  readonly push: string;
  readonly payload?: unknown;
}

/** 客户端收到的一条回包：带 id，形状和以前一样。 */
export interface TaskMcpReplyFrame {
  readonly protocol: string;
  readonly id: string;
  readonly ok: boolean;
  readonly result?: unknown;
  readonly error?: string;
  readonly reason?: string;
}

/** 认一帧推送：协议对、没有 id、push 是非空字符串；缺一样都不算推送，照旧当回包或丢掉。 */
export function isTaskMcpPushFrame(value: unknown): value is TaskMcpPushFrame {
  if (!isRecord(value)) return false;
  if (value['protocol'] !== TASK_MCP_PROTOCOL) return false;
  if (value['id'] !== undefined) return false;
  const push = value['push'];
  return typeof push === 'string' && push !== '';
}

/**
 * 客户端把管道上的一行拆成推送帧或回包：没有 id 的推送帧先认，带 id 的照旧当回包配请求。
 * 坏行、别的协议、空 id 都回 null（和以前一样丢掉），老客户端不认识的帧也不会打乱应答。
 */
export function readTaskMcpServerFrame(line: string): TaskMcpPushFrame | TaskMcpReplyFrame | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(line);
  } catch {
    return null;
  }
  if (isTaskMcpPushFrame(parsed)) return parsed;
  if (!isRecord(parsed) || parsed['protocol'] !== TASK_MCP_PROTOCOL) return null;
  const id = parsed['id'];
  if (typeof id !== 'string' || id === '') return null;
  return {
    protocol: TASK_MCP_PROTOCOL,
    id,
    ok: parsed['ok'] === true,
    ...(parsed['result'] === undefined ? {} : { result: parsed['result'] }),
    ...(typeof parsed['error'] === 'string' ? { error: parsed['error'] } : {}),
    ...(typeof parsed['reason'] === 'string' ? { reason: parsed['reason'] } : {}),
  };
}

/** 服务端往一条连接写一帧推送：没有 id，认不出 id 的老客户端照旧丢掉，不影响那条连接上的请求/应答。 */
export function writeTaskMcpPush(socket: TaskMcpPipeSocket, push: string, payload?: unknown): void {
  if (socket.destroyed) return;
  socket.write(
    `${JSON.stringify({
      protocol: TASK_MCP_PROTOCOL,
      push,
      ...(payload === undefined ? {} : { payload }),
    })}\n`,
  );
}

/**
 * 只读查询（查状态、按编号取、看汇总）：这种命令不回推。
 * 等的人自己每拍发的就是这几条，回推会变成「自己叫醒自己」，越等越忙。
 */
export function isTaskMcpReadOnlyCommand(command: unknown): boolean {
  if (!isRecord(command)) return true;
  const payload = isRecord(command['payload']) ? command['payload'] : {};
  const op = payload['op'];
  if (op === 'state' || op === 'summary') return true;
  // 任务中心里的 state（看现状）、lookup（按编号取）、finishedPage（翻已结束的页）、
  // report（按 kind 现算一份报告全文）也是只读。
  return op === 'center' && CENTER_READ_ONLY_ACTIONS.has(String(payload['action']));
}

/** 任务中心里只查不改的动作。 */
const CENTER_READ_ONLY_ACTIONS: ReadonlySet<string> = new Set([
  'state',
  'lookup',
  'finishedPage',
  'report',
]);

/**
 * 只续命、记进展、记用量的任务中心动作：不改任务状态，不往下推。
 * 几个成员 30 秒一跳、主脑在岗心跳都推的话，等的人每几秒被叫醒一次、回头整查任务中心，
 * 反把任务中心压慢（2026-12-09 派满风日志每 5 秒醒一次）。状态真变了的（交回、卡住、失联）另有命令推。
 */
const CENTER_QUIET_ACTIONS: ReadonlySet<string> = new Set([
  'heartbeat',
  'renew',
  'recordUsage',
  'commanderBeat',
]);

/** 这条命令改完要不要往下推一帧：只读的、只续命记进展的都不推。 */
function shouldPushAfter(command: unknown): boolean {
  if (isTaskMcpReadOnlyCommand(command)) return false;
  if (!isRecord(command)) return false;
  const payload = isRecord(command['payload']) ? command['payload'] : {};
  return !(payload['op'] === 'center' && CENTER_QUIET_ACTIONS.has(String(payload['action'])));
}

/** 推送里带哪件活：带 taskId 的推送只叫醒等这件活的人，没带的当通用变化。 */
function pushPayloadOf(command: unknown): Record<string, unknown> {
  if (!isRecord(command)) return {};
  const payload = isRecord(command['payload']) ? command['payload'] : {};
  const input = isRecord(payload['input']) ? payload['input'] : {};
  const taskId =
    typeof payload['taskId'] === 'string'
      ? payload['taskId']
      : typeof input['taskId'] === 'string'
        ? input['taskId']
        : '';
  return {
    ...(typeof command['pluginId'] === 'string' ? { pluginId: command['pluginId'] } : {}),
    ...(typeof payload['op'] === 'string' ? { op: payload['op'] } : {}),
    ...(typeof payload['action'] === 'string' ? { action: payload['action'] } : {}),
    ...(taskId === '' ? {} : { taskId }),
  };
}

/** 订阅处：同一条管道上的连接都挂在这；改完任务中心 publish 一帧，等的人立刻去查。 */
export interface TaskMcpPushHub {
  /** 现在挂着几个订阅：收尾时核对有没有摘干净。 */
  readonly size: number;
  /** 挂一个订阅，回的那一趟把它摘掉。 */
  subscribe(listener: (frame: TaskMcpPushFrame) => void): () => void;
  publish(push: string, payload?: unknown): void;
}

/** 开一处推送订阅：挂监听、摘监听、publish 一帧都在这一份里。 */
export function createTaskMcpPushHub(): TaskMcpPushHub {
  const listeners = new Set<(frame: TaskMcpPushFrame) => void>();
  return {
    get size() {
      return listeners.size;
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    publish(push, payload) {
      const frame: TaskMcpPushFrame = {
        protocol: TASK_MCP_PROTOCOL,
        push,
        ...(payload === undefined ? {} : { payload }),
      };
      for (const listener of [...listeners]) {
        try {
          listener(frame);
        } catch {
          // 一条连接写不出来不动别的订阅。
        }
      }
    },
  };
}

/** 一个进程一份推送处：基座和外壳各跑一个进程，正好各一份，基座那边不用改就自动有了推送。
 *  一个进程里开了两条管道（单测、开发版）时推送会串一条，收到推送只是「去查一趟」，多查一次不碍事。 */
let sharedPushHub: TaskMcpPushHub | null = null;
export function sharedTaskMcpPushHub(): TaskMcpPushHub {
  sharedPushHub ??= createTaskMcpPushHub();
  return sharedPushHub;
}

/** 订阅帧里的 events：只认任务中心和派活通知两种推送，写错了（或空）回 null，让服务端明说订阅写错了。 */
function readSubscribeEvents(value: unknown): string[] | null {
  if (!isRecord(value)) return null;
  const events = value['events'];
  if (!Array.isArray(events)) return [TASK_MCP_PUSH_TASK_CHANGED];
  const allowed: readonly string[] = [TASK_MCP_PUSH_TASK_CHANGED, TASK_MCP_PUSH_DISPATCH_NOTICE];
  const wanted = events.filter(
    (item): item is string => typeof item === 'string' && allowed.includes(item),
  );
  return wanted.length === 0 ? null : wanted;
}

/** 派活通知推送的载荷：派活插件那条提醒，加上这件活的编号。 */
export interface TaskMcpDispatchNoticePayload {
  readonly kind: DispatchNoticeKind;
  readonly status: string;
  readonly message: string;
  readonly taskId: string;
  readonly at: number;
}

/** 解析派活通知载荷：表外种类、缺了的必填项都回 null，taskId 可缺省按空串收下，坏载荷不叫醒等的人。 */
export function parseTaskMcpDispatchNoticePayload(
  value: unknown,
): TaskMcpDispatchNoticePayload | null {
  if (!isRecord(value)) return null;
  const kind = value['kind'];
  const status = value['status'];
  const message = value['message'];
  const taskId = value['taskId'];
  const at = value['at'];
  const kinds: readonly string[] = DISPATCH_NOTICE_KINDS;
  if (typeof kind !== 'string' || !kinds.includes(kind)) return null;
  if (typeof status !== 'string' || status === '') return null;
  if (typeof message !== 'string' || message === '') return null;
  if (taskId !== undefined && typeof taskId !== 'string') return null;
  if (typeof at !== 'number' || !Number.isFinite(at)) return null;
  return {
    kind: kind as DispatchNoticeKind,
    status,
    message,
    taskId: typeof taskId === 'string' ? taskId : '',
    at,
  };
}

/**
 * 一条管道连接的处理：一行一个 JSON，按 id 配回包。
 * 带 subscribe 的帧是订阅推送：回一条回执后，这条连接往后还会收到没有 id 的推送帧。
 * 外壳和基座各开自己的 net.Server，收下连接后都交给这一份，免得协议写两遍。
 */
export function serveTaskMcpConnection(
  socket: TaskMcpPipeSocket,
  handlers: TaskMcpPipeHandlers,
  expectedToken?: string,
  hub: TaskMcpPushHub = sharedTaskMcpPushHub(),
): void {
  const encoder = new TextEncoder();
  let buffer = '';
  let queue: Promise<void> = Promise.resolve();
  // 这条连接挂了订阅：断开时摘干净，别在共享推送处留手尾。
  let unsubscribe: (() => void) | null = null;
  const dropSubscription = () => {
    if (unsubscribe === null) return;
    const off = unsubscribe;
    unsubscribe = null;
    off();
  };
  socket.on('error', () => {
    dropSubscription();
    socket.destroy();
  });
  socket.on('close', dropSubscription);
  socket.on('data', (chunk: string) => {
    buffer += chunk;
    if (encoder.encode(buffer).length > TASK_MCP_MESSAGE_MAX_BYTES) {
      socket.destroy();
      return;
    }
    const lines = buffer.split('\n');
    buffer = lines.pop() ?? '';
    queue = queue.then(async () => {
      for (const line of lines) {
        if (socket.destroyed) return;
        if (line.trim() === '') continue;
        let request: unknown;
        try {
          request = JSON.parse(line);
        } catch {
          writeLine(socket, { id: '', ok: false, error: 'JSON 格式不对' });
          continue;
        }
        const record = isRecord(request) ? request : {};
        const id = typeof record['id'] === 'string' ? record['id'] : '';
        // 令牌不对当场回「令牌不对」并断开，后面的命令一条都不执行。
        if (expectedToken !== undefined && record['token'] !== expectedToken) {
          writeLine(socket, { id, ok: false, error: '令牌不对' });
          socket.destroy();
          return;
        }
        const command = record['command'];
        if (record['protocol'] !== TASK_MCP_PROTOCOL) {
          writeLine(socket, {
            id,
            ok: false,
            reason: 'bad-protocol',
            error:
              '协议版本要 ' +
              TASK_MCP_PROTOCOL +
              '，收到的是 ' +
              JSON.stringify(record['protocol']),
          });
          continue;
        }
        if (id === '') {
          writeLine(socket, {
            id,
            ok: false,
            reason: 'missing-id',
            error: '命令缺 id，每条命令要带一个非空字符串 id',
          });
          continue;
        }
        // 订阅推送：不带 command，回一条回执后这条连接就挂在推送处，往后只多收没有 id 的推送帧。
        if (record['subscribe'] !== undefined) {
          const events = readSubscribeEvents(record['subscribe']);
          if (events === null) {
            writeLine(socket, {
              id,
              ok: false,
              reason: 'bad-subscribe',
              error:
                '订阅要写成 { subscribe: { events: ["' +
                TASK_MCP_PUSH_TASK_CHANGED +
                '", "' +
                TASK_MCP_PUSH_DISPATCH_NOTICE +
                '"] } }',
            });
            continue;
          }
          dropSubscription();
          unsubscribe = hub.subscribe((frame) => {
            if (!events.includes(frame.push)) return;
            writeLine(socket, {
              push: frame.push,
              ...(frame.payload === undefined ? {} : { payload: frame.payload }),
            });
          });
          writeLine(socket, { id, ok: true, result: { subscribed: events } });
          continue;
        }
        const knowledge = isTaskMcpKnowledgeCommand(command) ? command : null;
        const gemini = isTaskMcpGeminiCommand(command) ? command : null;
        if (knowledge === null && gemini === null) {
          const check = explainTaskMcpCommand(command);
          if (!check.ok) {
            writeLine(socket, { id, ok: false, reason: check.reason, error: check.hint });
            continue;
          }
        }
        try {
          if (knowledge !== null && handlers.knowledge === undefined) {
            throw new Error('这个版本的风还查不了知识库');
          }
          if (gemini !== null && handlers.gemini === undefined) {
            throw new Error('这个版本的风还接不了 Gemini');
          }
          const result =
            knowledge !== null && handlers.knowledge !== undefined
              ? await handlers.knowledge(knowledge)
              : gemini !== null && handlers.gemini !== undefined
                ? await handlers.gemini(gemini)
                : await handlers.sendCommand(command);
          writeLine(socket, { id, ok: true, result });
          // 会改状态的命令往下推一帧：同一处等着的连接立刻去查，不用等下一拍；
          // 只读查询、心跳和记进展不推，免得等的人自己叫醒自己、被别人的心跳频频叫醒。
          if (shouldPushAfter(command)) {
            hub.publish(TASK_MCP_PUSH_TASK_CHANGED, pushPayloadOf(command));
          }
        } catch (error) {
          writeLine(socket, {
            id,
            ok: false,
            error: error instanceof Error ? error.message : String(error),
          });
        }
      }
    });
  });
}

/** 订阅推送的一头：连接一直活着就等推送；断了就一直等，不再空转把等的人叫醒。 */
export interface TaskMcpPushStream {
  /** 等下一帧推送；这条连接已经断了就一直等下去（等的人另有按间隔查的兜底）。 */
  next(): Promise<void>;
  /** 这条连接还活着没有。 */
  readonly alive: boolean;
  close(): void;
}

/** 管道客户端用得上的最小 socket 接口：node:net 的 Socket 直接就能当。 */
interface PushSocket {
  setEncoding(encoding: string): void;
  write(text: string): void;
  end(): void;
  destroy(): void;
  on(event: 'connect', listener: () => void): void;
  on(event: 'data', listener: (chunk: string) => void): void;
  on(event: 'error', listener: (error: unknown) => void): void;
  on(event: 'close', listener: () => void): void;
}

/** 订阅推送要给的几项：管道、令牌、只等哪件活、回执等多久。 */
export interface OpenTaskMcpPushStreamOptions {
  readonly path: string;
  readonly token?: string;
  /** 只认这件活的推送；不给就是什么都听。 */
  readonly taskId?: string;
  readonly events?: readonly string[];
  /** 订阅回执照等多久；到点没回就当这条管道不支持推送（老版本的风）。 */
  readonly ackTimeoutMs?: number;
  /** 测试用：自己造一条连接，不去碰本机管道。 */
  readonly createConnection?: (path: string) => PushSocket;
}

/** 默认等订阅回执多久：老版本的风不会理订阅，等这么久就退回按间隔查。 */
export const TASK_MCP_PUSH_ACK_TIMEOUT_MS = 2000;

/** 连一条管道：Node 的 net.Socket 直接当 PushSocket 用。 */
async function connectPushSocket(path: string): Promise<PushSocket> {
  const net = await import('node:net');
  const socket = net.createConnection(path);
  await new Promise<void>((resolveReady, rejectReady) => {
    socket.once('connect', () => {
      resolveReady();
    });
    socket.once('error', (error) => {
      rejectReady(error);
    });
  });
  return socket as unknown as PushSocket;
}

/**
 * 订阅任务中心推送：连上管道发一条订阅帧，回执说行就回一条能等的流；
 * 连不上、这条管道不支持推送（老版本的风、回执报错、等不到回执）都回 null，调用方照旧按间隔查。
 */
export async function openTaskMcpPushStream(
  options: OpenTaskMcpPushStreamOptions,
): Promise<TaskMcpPushStream | null> {
  const events = options.events ?? [TASK_MCP_PUSH_TASK_CHANGED];
  const wantedTask = (options.taskId ?? '').trim();
  const ackTimeoutMs = options.ackTimeoutMs ?? TASK_MCP_PUSH_ACK_TIMEOUT_MS;
  const subscribeId = 'push-subscribe-1';
  let socket: PushSocket;
  try {
    socket = options.createConnection?.(options.path) ?? (await connectPushSocket(options.path));
  } catch {
    return null;
  }

  let ended = false;
  let buffer = '';
  let waiters: (() => void)[] = [];
  let settleAck: ((ok: boolean) => void) | null = null;
  const ack = new Promise<boolean>((resolveAck) => {
    settleAck = resolveAck;
  });
  const wakeWaiters = () => {
    const waiting = waiters;
    waiters = [];
    for (const wake of waiting) wake();
  };
  const finish = () => {
    if (ended) return;
    ended = true;
    settleAck?.(false);
    settleAck = null;
    wakeWaiters();
  };
  // 推送里带了别的件的 taskId 就不叫醒：等的人只听自己那件。
  const matches = (frame: TaskMcpPushFrame): boolean => {
    if (!events.includes(frame.push)) return false;
    if (wantedTask === '') return true;
    const payload = isRecord(frame.payload) ? frame.payload : {};
    const taskId = payload['taskId'];
    return typeof taskId !== 'string' || taskId === '' || taskId === wantedTask;
  };

  socket.setEncoding('utf8');
  socket.on('error', finish);
  socket.on('close', finish);
  socket.on('data', (chunk: string) => {
    buffer += String(chunk);
    const lines = buffer.split('\n');
    buffer = lines.pop() ?? '';
    for (const line of lines) {
      if (line.trim() === '') continue;
      const frame = readTaskMcpServerFrame(line);
      if (frame === null) continue;
      if (isTaskMcpPushFrame(frame)) {
        if (matches(frame)) wakeWaiters();
        continue;
      }
      if (frame.id !== subscribeId || settleAck === null) continue;
      const settle = settleAck;
      settleAck = null;
      settle(frame.ok);
    }
  });
  socket.write(
    `${JSON.stringify({
      protocol: TASK_MCP_PROTOCOL,
      ...(options.token === undefined ? {} : { token: options.token }),
      id: subscribeId,
      subscribe: { events },
    })}\n`,
  );

  const acked =
    (await Promise.race([
      ack,
      new Promise<boolean>((resolveTimeout) => {
        const timer = setTimeout(() => {
          resolveTimeout(false);
        }, ackTimeoutMs);
        void ack.then(() => {
          clearTimeout(timer);
        });
      }),
    ])) === true;

  if (!acked) {
    ended = true;
    try {
      socket.destroy();
    } catch {
      // 已经断了。
    }
    return null;
  }

  return {
    get alive() {
      return !ended;
    },
    next() {
      if (ended) return new Promise<void>(() => undefined);
      return new Promise<void>((wake) => {
        waiters.push(wake);
      });
    },
    close() {
      finish();
      try {
        socket.end();
      } catch {
        // 已经断了。
      }
    },
  };
}

/**
 * 等的人自己算该连哪条管道：FENG_MCP_PIPE 最优先，其次数据文件夹里基座地址文件记的管道；
 * 令牌只在基座还活着时用地址文件那份，老外壳那份不验令牌就发空令牌。
 */
export async function resolveTaskMcpPushTarget(
  env: Record<string, string | undefined>,
): Promise<{ path: string; token: string } | null> {
  const override = (env['FENG_MCP_PIPE'] ?? '').trim();
  const dataRoot = (env['FENG_DATA_DIR'] ?? '').trim();
  try {
    const os = await import('node:os');
    const identity = os.hostname() + '\\' + os.userInfo().username;
    const path = await clientTaskMcpPipePath(
      override === '' ? undefined : override,
      identity,
      dataRoot === '' ? undefined : dataRoot,
    );
    if (path === '') return null;
    const address = dataRoot === '' ? null : await readBasePipeAddress(dataRoot);
    const token = address !== null && isBaseProcessAlive(address.pid) ? address.token : '';
    return { path, token };
  } catch {
    return null;
  }
}
