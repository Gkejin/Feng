import {
  TASK_MCP_PROTOCOL,
  explainTaskMcpCommand,
  isTaskMcpGeminiCommand,
  isTaskMcpKnowledgeCommand,
  taskMcpPipeName,
  type TaskMcpGeminiCommand,
  type TaskMcpKnowledgeCommand,
} from './mcp-bridge.js';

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

/**
 * 一条管道连接的处理：一行一个 JSON，按 id 配回包。
 * 外壳和基座各开自己的 net.Server，收下连接后都交给这一份，免得协议写两遍。
 */
export function serveTaskMcpConnection(
  socket: TaskMcpPipeSocket,
  handlers: TaskMcpPipeHandlers,
  expectedToken?: string,
): void {
  const encoder = new TextEncoder();
  let buffer = '';
  let queue: Promise<void> = Promise.resolve();
  socket.on('error', () => socket.destroy());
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
