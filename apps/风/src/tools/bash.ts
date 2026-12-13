import { constants, mkdtempSync, rmSync, rmdirSync, writeFileSync } from 'node:fs';
import { access as fsAccess } from 'node:fs/promises';
import { constants as osConstants, tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { spawn } from 'child_process';
import { type Static, Type } from 'typebox';
import {
  DETACHED_LAUNCH_GUIDELINE,
  type DetachedSpawn,
  runDetachedLaunchCommand,
} from './detached-launch.ts';
import { waitForChildProcess } from '../utils/child-process.ts';
import { truthyOr } from '../utils/text.ts';
import {
  getShellConfig,
  getShellEnv,
  killProcessTree,
  type ShellConfig,
  trackDetachedChildPid,
  untrackDetachedChildPid,
} from '../utils/shell.ts';
import type { ExtensionContext, ToolDefinition } from './types.ts';
import { OutputAccumulator } from './output-accumulator.ts';
import { type TypeBoxAgentTool, wrapToolDefinition } from './tool-definition-wrapper.ts';
import { checkProcessKillCommand, KILL_GUARD_MESSAGE } from './process-kill-guard.ts';
import { checkSharedWorkspaceGitCommand, SHARED_GIT_GUARD_MESSAGE } from './git-shared-guard.ts';
import {
  commandTouchesSecretRuntimeAddress,
  SECRET_FILE_GUARD_MESSAGE,
} from './secret-file-guard.ts';
import { formatSize, SHELL_MAX_BYTES, SHELL_MAX_LINES, type TruncationResult } from './truncate.ts';
import {
  acquireHeavySlot,
  DEFAULT_HEAVY_SILENT_MINUTES,
  formatHeavyWaitMessage,
  getHeavySlotDir,
  heavySilentMinutes,
  heavySlots,
  isHeavyCommand,
  type HeavySlotLease,
} from './heavy-command.ts';
import { MAX_TIMEOUT_MS as PTC_MAX_TIMEOUT_MS } from '../ptc/types.ts';

const BASH_UPDATE_THROTTLE_MS = 100;
/** alert_only 下到点只报预警，之后每隔这么久重报一次，直到命令自然结束或上级叫停。 */
const ALERT_REPEAT_MS = 3 * 60_000;
const MAX_TIMEOUT_MS = 2_147_483_647;
/** Output limit of `structuredContent.output`, which programmatic callers such as codemode scripts receive. */
const STRUCTURED_OUTPUT_MAX_BYTES = 1024 * 1024;
const MAX_TIMEOUT_SECONDS = MAX_TIMEOUT_MS / 1000;
/**
 * 未显式传 timeout 时的默认超时（秒）。
 * 全仓搜索类命令极易跑上十几分钟，调用方不传也必须能被自动打断。
 */
export const DEFAULT_TIMEOUT_SECONDS = 120;
/** 一条命令在 ptc 子调用里的最长时限（分钟），说明文案跟着这个常量走。 */
const MAX_COMMAND_MINUTES = PTC_MAX_TIMEOUT_MS / 60_000;

function errorMessageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function resolveTimeoutMs(timeout: number | undefined): number | undefined {
  if (timeout === undefined) return undefined;
  if (!Number.isFinite(timeout) || timeout <= 0) {
    throw new Error('Invalid timeout: must be a finite number of seconds');
  }

  const timeoutMs = timeout * 1000;
  if (timeoutMs > MAX_TIMEOUT_MS) {
    throw new Error(`Invalid timeout: maximum is ${MAX_TIMEOUT_SECONDS} seconds`);
  }
  return timeoutMs;
}

/**
 * Windows 上 Git Bash 不认 `nul` 这个设备名，`>nul`、`2>nul` 这类写法会真的在项目根目录建一个叫 nul 的文件。
 * 执行前把重定向到 nul 的写法统一改成 /dev/null；单引号、双引号里的字符串原样不动。
 */
const NUL_REDIRECT_PATTERN = /((?:\d+|&)?>>?)(\s*)nul(?=[\s;&|)]|$)/gi;
const QUOTED_OR_TEXT_PATTERN = /("[^"]*"|'[^']*'|[^"']+)/g;

function rewriteNulRedirectsToDevNull(command: string): string {
  return command.replace(QUOTED_OR_TEXT_PATTERN, (segment) => {
    // 引号段原样返回，只改写引号外的重定向。
    if (segment.startsWith('"') || segment.startsWith("'")) return segment;
    return segment.replace(NUL_REDIRECT_PATTERN, '$1$2/dev/null');
  });
}

const bashSchema = Type.Object({
  command: Type.String({ description: 'Shell command to execute' }),
  timeout: Type.Optional(
    Type.Number({
      description: `Timeout in seconds (optional, defaults to ${DEFAULT_TIMEOUT_SECONDS})`,
    }),
  ),
});

export const bashToolSystemPromptContribution = {
  snippet: 'Execute bash commands (ls, grep, find, etc.)',
  guidelines: [
    'You can inspect PI_* environment variables for current model and session details.',
    DETACHED_LAUNCH_GUIDELINE,
  ],
} as const;

export type BashToolInput = Static<typeof bashSchema>;

/**
 * Result for programmatic callers such as codemode scripts. A non-zero exit code is an error result for the model, but scripts still resolve to this value.
 * `output` is not limited like the model-facing output: callers decide how much of it reaches the model.
 */
const bashOutputSchema = Type.Object({
  output: Type.String({ description: 'Combined stdout and stderr, possibly truncated' }),
  truncated: Type.Boolean(),
  full_output_path: Type.Optional(Type.String({ description: 'Full output, when truncated' })),
  exit_code: Type.Number(),
  wall_time_seconds: Type.Number(),
});

export type BashToolOutput = Static<typeof bashOutputSchema>;

export interface BashToolDetails {
  truncation?: TruncationResult;
  fullOutputPath?: string;
}

/**
 * Pluggable operations for the bash tool.
 * Override these to delegate command execution to remote systems (for example SSH).
 */
export interface BashOperations {
  /**
   * Execute a command and stream output.
   * @param command The command to execute
   * @param cwd Working directory
   * @param options Execution options
   * @returns Promise resolving to the exit code. Report signal terminations as 128 + signal number;
   * a null exit code is treated as a failed command.
   */
  exec: (
    command: string,
    cwd: string,
    options: {
      onData: (data: Buffer) => void;
      /** 拿到子进程号时回调，给看门狗预警上报 pid。 */
      onPid?: (pid: number | undefined) => void;
      signal?: AbortSignal;
      timeout?: number;
      env?: NodeJS.ProcessEnv;
    },
  ) => Promise<{ exitCode: number | null }>;
}

/**
 * Timeout of the local shell backend. Its message keeps the `timeout:<seconds>` form custom operations throw.
 * `shellExit` is set when the shell itself exited before the deadline, so the tool was only still waiting
 * because background processes kept writing to the inherited stdout/stderr pipes (#11613).
 */
class ShellTimeoutError extends Error {
  readonly shellExit: { exitCode: number; afterSeconds: number } | undefined;

  constructor(
    timeout: number | undefined,
    shellExit: { exitCode: number; afterSeconds: number } | undefined,
  ) {
    super(`timeout:${timeout}`);
    this.shellExit = shellExit;
  }
}

/**
 * 命令走 stdin 给 shell 时，脚本改放临时文件作参数，标准输入另给空管道并立刻关。
 * 不这样，shell 从管道读到 EOF 后子进程还能接着读未消费的脚本文本，python -、cat、read 就挂住。
 */
function writeCommandScript(command: string): string {
  const dir = mkdtempSync(join(tmpdir(), 'feng-shell-script-'));
  const file = join(dir, 'command.sh');
  writeFileSync(file, command, 'utf8');
  return file;
}

/** 脚本文件和它那层临时目录一起收走，别在临时目录里留垃圾。 */
function removeCommandScript(file: string | undefined): void {
  if (!file) return;
  const dir = dirname(file);
  rmSync(file, { force: true });
  if (basename(dir).startsWith('feng-shell-script-')) {
    try {
      rmdirSync(dir);
    } catch {
      // 别的进程还能看见这个临时目录，留给它自己收。
    }
  }
}

/** Shared process execution used by the built-in shell tools. */
export function createLocalShellOperations(
  shellName: string,
  resolveShellConfig: () => ShellConfig,
): BashOperations {
  return {
    exec: async (command, cwd, { onData, onPid, signal, timeout, env }) => {
      const timeoutMs = resolveTimeoutMs(timeout);
      if (signal?.aborted) {
        throw new Error('aborted');
      }
      const shellConfig = resolveShellConfig();
      let scriptFile: string | undefined;
      let spawnArgs = [...shellConfig.args];
      const commandFromStdin = shellConfig.commandTransport === 'stdin';
      if (!commandFromStdin) spawnArgs.push(command);
      try {
        await fsAccess(cwd, constants.F_OK);
      } catch {
        throw new Error(
          `Working directory does not exist: ${cwd}\nCannot execute ${shellName} commands.`,
        );
      }
      if (commandFromStdin) {
        // -s 是「从标准输入读脚本」；脚本改走文件后必须去掉，否则 bash 只把文件当位置参数。
        spawnArgs = shellConfig.args.filter((arg) => arg !== '-s');
        scriptFile = writeCommandScript(command);
        spawnArgs.push(scriptFile);
      }
      const child = spawn(shellConfig.shell, spawnArgs, {
        cwd,
        detached: process.platform !== 'win32',
        env: env ?? getShellEnv(),
        // stdin 型 shell 从临时脚本读命令，标准输入留给命令自己并立刻关；argv 型不需要标准输入。
        stdio: [commandFromStdin ? 'pipe' : 'ignore', 'pipe', 'pipe'],
        windowsHide: true,
      });
      if (commandFromStdin) {
        child.stdin?.on('error', () => undefined);
        child.stdin?.end();
      }
      if (child.pid) trackDetachedChildPid(child.pid);
      onPid?.(child.pid);
      const startedAt = performance.now();
      let shellExitedAfterMs: number | undefined;
      child.once('exit', () => {
        shellExitedAfterMs = performance.now() - startedAt;
      });
      let timedOut = false;
      let exitedBeforeDeadlineAfterMs: number | undefined;
      let timeoutHandle: NodeJS.Timeout | undefined;
      const onAbort = () => {
        if (child.pid) killProcessTree(child.pid);
      };

      try {
        // Set timeout if provided.
        if (timeoutMs !== undefined) {
          timeoutHandle = setTimeout(() => {
            timedOut = true;
            exitedBeforeDeadlineAfterMs = shellExitedAfterMs;
            // Also when the shell already exited: on Unix the group kill still reaches background
            // processes holding the pipes. Windows cannot find them once the shell pid is gone.
            if (child.pid) killProcessTree(child.pid);
          }, timeoutMs);
        }
        // Stream stdout and stderr.
        child.stdout?.on('data', onData);
        child.stderr?.on('data', onData);
        // Handle abort signal by killing the entire process tree.
        if (signal) {
          if (signal.aborted) onAbort();
          else signal.addEventListener('abort', onAbort, { once: true });
        }
        // Handle shell spawn errors and wait for the process to terminate without hanging
        // on inherited stdio handles held by detached descendants.
        const exitCode = await waitForChildProcess(child);
        if (signal?.aborted) {
          throw new Error('aborted');
        }
        // A signal-killed shell has no exit code. Use the standard shell convention so
        // callers do not mistake the termination for a successful command.
        const signalCode = child.signalCode;
        const resolvedExitCode =
          exitCode ?? (signalCode ? 128 + (osConstants.signals[signalCode] ?? 0) : 1);
        if (timedOut) {
          throw new ShellTimeoutError(
            timeout,
            exitedBeforeDeadlineAfterMs !== undefined
              ? {
                  exitCode: resolvedExitCode,
                  afterSeconds: Math.round(exitedBeforeDeadlineAfterMs / 100) / 10,
                }
              : undefined,
          );
        }
        return { exitCode: resolvedExitCode };
      } finally {
        if (child.pid) untrackDetachedChildPid(child.pid);
        if (timeoutHandle) clearTimeout(timeoutHandle);
        if (signal) signal.removeEventListener('abort', onAbort);
        removeCommandScript(scriptFile);
      }
    },
  };
}

/**
 * Create bash operations using pi's built-in local shell execution backend.
 *
 * This is useful for extensions that intercept user_bash and still want pi's
 * standard local shell behavior while wrapping or rewriting commands.
 */
export function createLocalBashOperations(options?: {
  shellPath?: string | undefined;
}): BashOperations {
  return createLocalShellOperations('bash', () => getShellConfig(options?.shellPath));
}

export interface BashSpawnContext {
  command: string;
  cwd: string;
  env: NodeJS.ProcessEnv;
}

export type BashSpawnHook = (context: BashSpawnContext) => BashSpawnContext;

function resolveSpawnContext(
  command: string,
  cwd: string,
  spawnHook: BashSpawnHook | undefined,
  exposeSessionEnvironment: boolean,
  ctx: ExtensionContext | undefined,
): BashSpawnContext {
  const env = { ...getShellEnv() };
  delete env['PI_SESSION_ID'];
  delete env['PI_SESSION_FILE'];
  delete env['PI_PROVIDER'];
  delete env['PI_MODEL'];
  delete env['PI_REASONING_LEVEL'];
  // 风不把会话编号、模型名这类 PI_* 环境变量传给子命令：辅助蜂群用不上，少一处泄露面
  void exposeSessionEnvironment;
  void ctx;
  const baseContext: BashSpawnContext = { command, cwd, env };
  return spawnHook ? spawnHook(baseContext) : baseContext;
}

/** 看门狗到点时上报的预警；只报不杀，交给上级决定。 */
/** 命令因本机系统资源故障结束时，给模型的报错开头。 */
export const SYSTEM_RESOURCE_FAILURE_TEXT =
  '这是本机系统资源故障（起不了新进程或内存不够），不是代码或测试的错，不要为它改代码，先停手等资源恢复';

/** Windows 上起不了新进程（DLL 初始化失败）和提交内存不足的退出码，有符号、无符号两种写法都认。 */
const SYSTEM_FAILURE_EXIT_CODES: ReadonlyMap<number, string> = new Map([
  [-1073741502, 'DLL 初始化失败，系统起不了新进程'],
  [3221225794, 'DLL 初始化失败，系统起不了新进程'],
  [-1073741523, '提交内存不足'],
  [3221225773, '提交内存不足'],
]);

/** 起进程时报的系统资源错误码。 */
const SYSTEM_FAILURE_ERROR_CODES: ReadonlyMap<string, string> = new Map([
  ['ENOMEM', '内存不够，起不了新进程'],
  ['EAGAIN', '系统暂时起不了新进程'],
  ['EMFILE', '打开的文件句柄用完了'],
]);

/**
 * 判断一条命令是不是因为本机系统资源故障才失败的；是就返回原因，不是返回 undefined。
 * 只认退出码、起进程的错误码和 Node 堆内存用完这几种确定的情形；普通的非 0 退出码不算。
 */
export function systemResourceFailure(input: {
  readonly exitCode?: number | null;
  readonly error?: unknown;
  readonly output?: string;
}): string | undefined {
  if (input.exitCode !== undefined && input.exitCode !== null) {
    const byExit = SYSTEM_FAILURE_EXIT_CODES.get(input.exitCode);
    if (byExit !== undefined) return `${byExit}（退出码 ${input.exitCode}）`;
  }
  const error = input.error;
  if (typeof error === 'object' && error !== null) {
    const code = (error as { code?: unknown }).code;
    if (typeof code === 'string') {
      const byCode = SYSTEM_FAILURE_ERROR_CODES.get(code);
      if (byCode !== undefined) return `${byCode}（${code}）`;
    }
  }
  const failed = input.exitCode !== 0 || input.error !== undefined;
  if (failed && input.output?.includes('Reached heap limit') === true) {
    return 'Node 进程内存用完（Reached heap limit）';
  }
  return undefined;
}

export interface CommandAlert {
  /** silent：长时间没输出；timeout：到了时限；system：本机系统资源故障导致命令失败。 */
  kind: 'silent' | 'timeout' | 'system';
  command: string;
  /** 从命令开始到报警经过的毫秒。 */
  elapsedMs: number;
  /** 报警时命令末尾的输出，给上级判断现场。 */
  tailOutput: string;
  /** 命令进程号（拿不到时为 undefined）。 */
  pid: number | undefined;
}

export type CommandAlertHandler = (alert: CommandAlert) => void;

/** 上级精准叫停当前命令的控制器。工具执行时写入 stopCurrent，外部调用它只停当前这一条命令进程树。 */
export interface CommandControl {
  /** 没有命令在跑时为 undefined；上级带指导意见叫停：stopCurrent({ guidance: '…' })。 */
  stopCurrent?: (options?: { guidance?: string }) => void;
}

export interface BashToolOptions {
  /** Custom operations for command execution. Default: local shell */
  operations?: BashOperations;
  /** Command prefix prepended to every command (for example shell setup commands) */
  commandPrefix?: string;
  /** Optional explicit shell path from settings */
  shellPath?: string;
  /** Expose current Pi session metadata as PI_* environment variables. Default: true */
  exposeSessionEnvironment?: boolean;
  /** Hook to adjust command, cwd, or env before execution */
  spawnHook?: BashSpawnHook;
  /** 未显式传 timeout 时的默认超时（秒）。默认 DEFAULT_TIMEOUT_SECONDS */
  defaultTimeoutSeconds?: number;
  /** 看门狗模式：abort 到点就停（默认，兼容独立模式）；alert_only 到点只上报预警，不擅自中止。 */
  watchMode?: 'alert_only' | 'abort';
  /** 看门狗到点的预警回调；alert_only 下靠它把预警上报给上级。 */
  onCommandAlert?: CommandAlertHandler;
  /** 外部叫停控制器：工具执行时把「停当前命令」写进 stopCurrent，上级据此精准叫停并附指导意见。 */
  commandControl?: CommandControl;
  /** 只给单测替换常驻启动用的 spawn；生产走资源管理器代起。 */
  detachedLaunchSpawn?: DetachedSpawn | undefined;
}

export interface ShellToolConfig {
  name: string;
  label: string;
  shellName: string;
  prompt: string;
  promptSnippet: string;
  promptGuidelines?: readonly string[];
  tempFilePrefix: string;
}

export function createShellToolDefinition(
  cwd: string,
  config: ShellToolConfig,
  options?: BashToolOptions,
): ToolDefinition<typeof bashSchema, BashToolDetails | undefined> {
  const ops = options?.operations ?? createLocalBashOperations({ shellPath: options?.shellPath });
  const commandPrefix = options?.commandPrefix;
  const exposeSessionEnvironment = options?.exposeSessionEnvironment ?? true;
  const spawnHook = options?.spawnHook;
  const defaultTimeoutSeconds = options?.defaultTimeoutSeconds ?? DEFAULT_TIMEOUT_SECONDS;
  const watchMode = options?.watchMode ?? 'abort';
  const onCommandAlert = options?.onCommandAlert;
  const commandControl = options?.commandControl;
  const detachedLaunchSpawn = options?.detachedLaunchSpawn;
  return {
    name: config.name,
    label: config.label,
    description: `Execute a ${config.shellName} command in the current working directory. Returns stdout and stderr. Output is truncated to first and last ${SHELL_MAX_LINES} lines or ${SHELL_MAX_BYTES / 1024}KB total (whichever is hit first). If truncated, full output is saved to a temp file. Commands are stopped after ${defaultTimeoutSeconds} seconds unless an explicit timeout is given. 长命令两条限制：连续 ${DEFAULT_HEAVY_SILENT_MINUTES} 分钟没有输出会被停；一条命令最长 ${MAX_COMMAND_MINUTES} 分钟，超过 ${MAX_COMMAND_MINUTES} 分钟的拆成几条。跑长命令要前台跑、输出直接打到屏幕上，不重定向、不放后台、不接管道。When searching code, narrow the scope to a specific directory first instead of searching 参考源码/, 交接/ and node_modules/ together.\n${DETACHED_LAUNCH_GUIDELINE}`,
    promptSnippet: config.promptSnippet,
    ...(exposeSessionEnvironment && config.promptGuidelines
      ? { promptGuidelines: [...config.promptGuidelines] }
      : {}),
    parameters: bashSchema,
    outputSchema: bashOutputSchema,
    constrainedSampling: { type: 'json_schema', strict: 'prefer' },
    async execute(
      _toolCallId,
      { command, timeout }: { command: string; timeout?: number },
      signal?: AbortSignal,
      onUpdate?,
      ctx?: ExtensionContext,
    ) {
      const detached = runDetachedLaunchCommand(command, { spawn: detachedLaunchSpawn });
      if (detached !== undefined) {
        return {
          content: [{ type: 'text', text: detached }],
          details: undefined,
          structuredContent: {
            output: detached,
            truncated: false,
            exit_code: 0,
            wall_time_seconds: 0,
          },
        };
      }
      const resolvedCommand = commandPrefix ? `${commandPrefix}\n${command}` : command;
      const spawnContext = resolveSpawnContext(
        resolvedCommand,
        truthyOr(ctx?.cwd, cwd),
        spawnHook,
        exposeSessionEnvironment,
        ctx,
      );
      // 真正 spawn 之前挡住批量结束进程：拦下时把提示作为错误结果回给模型，
      // 不碰任何进程、也不产生输出。
      if (checkProcessKillCommand(spawnContext.command).verdict === 'block') {
        return {
          content: [{ type: 'text', text: KILL_GUARD_MESSAGE }],
          details: undefined,
          isError: true,
        };
      }
      // 共用工作区里同样在 spawn 之前挡住会还原别人改动的 git 命令。
      if (checkSharedWorkspaceGitCommand(spawnContext.command).verdict === 'block') {
        return {
          content: [{ type: 'text', text: SHARED_GIT_GUARD_MESSAGE }],
          details: undefined,
          isError: true,
        };
      }
      // 地址文件里有令牌，任何命令都不碰：shell 的读法太多，逐种识别不如一律拦。
      if (commandTouchesSecretRuntimeAddress(spawnContext.command)) {
        return {
          content: [{ type: 'text', text: SECRET_FILE_GUARD_MESSAGE }],
          details: undefined,
          isError: true,
        };
      }
      // 真正执行前把重定向到 nul 的写法换掉：Windows 上 bash 会真的建一个叫 nul 的文件。
      const execCommand =
        process.platform === 'win32'
          ? rewriteNulRedirectsToDevNull(spawnContext.command)
          : spawnContext.command;
      const output = new OutputAccumulator({
        maxLines: SHELL_MAX_LINES,
        maxBytes: SHELL_MAX_BYTES,
        tempFilePrefix: config.tempFilePrefix,
      });
      let acceptingOutput = true;
      let updateTimer: NodeJS.Timeout | undefined;
      let updateDirty = false;
      let lastUpdateAt = 0;

      const emitOutputUpdate = () => {
        if (!onUpdate || !updateDirty) return;
        updateDirty = false;
        lastUpdateAt = Date.now();
        const snapshot = output.snapshot({ persistIfTruncated: true });
        onUpdate({
          content: [{ type: 'text', text: snapshot.content || '' }],
          details: {
            ...(snapshot.truncation.truncated ? { truncation: snapshot.truncation } : {}),
            ...(snapshot.fullOutputPath !== undefined
              ? { fullOutputPath: snapshot.fullOutputPath }
              : {}),
          },
        });
      };

      const clearUpdateTimer = () => {
        if (updateTimer) {
          clearTimeout(updateTimer);
          updateTimer = undefined;
        }
      };

      const scheduleOutputUpdate = () => {
        if (!onUpdate) return;
        updateDirty = true;
        const delay = BASH_UPDATE_THROTTLE_MS - (Date.now() - lastUpdateAt);
        if (delay <= 0) {
          clearUpdateTimer();
          emitOutputUpdate();
          return;
        }
        updateTimer ??= setTimeout(() => {
          updateTimer = undefined;
          emitOutputUpdate();
        }, delay);
      };

      if (onUpdate) {
        onUpdate({ content: [], details: undefined });
      }

      const handleData = (data: Buffer) => {
        if (!acceptingOutput) return;
        output.append(data);
        scheduleOutputUpdate();
      };

      const finishOutput = async () => {
        acceptingOutput = false;
        output.finish();
        clearUpdateTimer();
        emitOutputUpdate();
        const snapshot = output.snapshot({ persistIfTruncated: true });
        await output.closeTempFile();
        return snapshot;
      };

      const formatOutput = (
        snapshot: Awaited<ReturnType<typeof finishOutput>>,
        emptyText = '(no output)',
      ) => {
        const truncation = snapshot.truncation;
        let text = snapshot.content || emptyText;
        let details: BashToolDetails | undefined;
        if (truncation.truncated) {
          details =
            snapshot.fullOutputPath === undefined
              ? { truncation }
              : { truncation, fullOutputPath: snapshot.fullOutputPath };
          if (truncation.lastLinePartial) {
            const lastLineSize = formatSize(output.getLastLineBytes());
            text += `\n\n[Showing head and tail, including the last ${formatSize(truncation.outputBytes)} of line ${truncation.totalLines} (line is ${lastLineSize}). Full output: ${snapshot.fullOutputPath}]`;
          } else {
            text += `\n\n[Showing head and tail of ${truncation.totalLines} lines (${SHELL_MAX_LINES} lines / ${formatSize(SHELL_MAX_BYTES)} limit). Full output: ${snapshot.fullOutputPath}]`;
          }
        }
        return { text, details };
      };

      const appendStatus = (text: string, status: string) =>
        `${text ? `${text}\n\n` : ''}${status}`;
      const startedAt = performance.now();
      const alertOnly = watchMode === 'alert_only';
      // 重活才上并发名额和静默看门狗；别的命令原样走。
      const heavy = isHeavyCommand(spawnContext.command);
      const silentMinutes = heavy ? heavySilentMinutes() : undefined;
      const runController = new AbortController();
      const abortFromCaller = () => runController.abort();
      if (signal) {
        if (signal.aborted) runController.abort();
        else signal.addEventListener('abort', abortFromCaller, { once: true });
      }
      let slotLease: HeavySlotLease | undefined;
      let silentTimer: NodeJS.Timeout | undefined;
      let silentRepeatTimer: NodeJS.Timeout | undefined;
      let silentStalled = false;
      let currentPid: number | undefined;
      let stoppedBySuperior = false;
      let superiorGuidance: string | undefined;

      const tailOfOutput = (): string => {
        const content = output.snapshot().content;
        const lines = content.split('\n').filter((line) => line.length > 0);
        return lines.slice(-20).join('\n');
      };
      // 预警上报只负责转达，外部回调抛错也不能影响正在跑的命令。
      const fireAlert = (kind: CommandAlert['kind'], note?: string) => {
        const handler = onCommandAlert;
        if (!handler) return;
        try {
          const tail = tailOfOutput();
          handler({
            kind,
            command: spawnContext.command,
            elapsedMs: Math.round(performance.now() - startedAt),
            tailOutput: note === undefined ? tail : `${note}${tail ? `\n${tail}` : ''}`,
            pid: currentPid,
          });
        } catch {
          // 上报失败不影响命令继续跑。
        }
      };
      const armSilentTimer = () => {
        if (silentMinutes === undefined) return;
        if (silentTimer) clearTimeout(silentTimer);
        if (silentRepeatTimer) {
          clearInterval(silentRepeatTimer);
          silentRepeatTimer = undefined;
        }
        silentTimer = setTimeout(() => {
          if (alertOnly) {
            // 上级接入模式：只报预警，不中止；之后每 3 分钟重报一次直到命令自然结束或上级叫停。
            fireAlert('silent');
            silentRepeatTimer = setInterval(() => fireAlert('silent'), ALERT_REPEAT_MS);
          } else {
            silentStalled = true;
            // abort 会让本地执行后端把整组子进程一起结束。
            runController.abort();
          }
        }, silentMinutes * 60_000);
      };
      // alert_only 下不把超时交给底层执行后端（那样会 killProcessTree），改由这里只报预警。
      let timeoutTimer: NodeJS.Timeout | undefined;
      let timeoutRepeatTimer: NodeJS.Timeout | undefined;
      const armAlertTimeout = () => {
        if (!alertOnly) return;
        const ms = (timeout ?? defaultTimeoutSeconds) * 1000;
        timeoutTimer = setTimeout(() => {
          fireAlert('timeout');
          timeoutRepeatTimer = setInterval(() => fireAlert('timeout'), ALERT_REPEAT_MS);
        }, ms);
      };
      // 上级叫停：只 abort 这条命令自己的控制器（底层据此结束它起的进程树），不碰会话的 signal。
      let stopFn: ((stopOptions?: { guidance?: string }) => void) | undefined;
      if (commandControl) {
        stopFn = (stopOptions) => {
          stoppedBySuperior = true;
          superiorGuidance = stopOptions?.guidance;
          runController.abort();
        };
        commandControl.stopCurrent = stopFn;
      }

      try {
        if (heavy) {
          slotLease = await acquireHeavySlot({
            slots: heavySlots(),
            dir: getHeavySlotDir(),
            signal: runController.signal,
            onWaiting: (ahead) => {
              output.append(Buffer.from(`${formatHeavyWaitMessage(ahead)}\n`));
              scheduleOutputUpdate();
            },
          });
        }
        armSilentTimer();
        armAlertTimeout();
        let exitCode: number | null;
        try {
          const result = await ops.exec(execCommand, spawnContext.cwd, {
            onData: (data) => {
              handleData(data);
              armSilentTimer();
            },
            onPid: (pid) => {
              currentPid = pid;
            },
            signal: runController.signal,
            // alert_only 下不把超时交给底层执行后端（那样会 killProcessTree），只由上面的定时器报预警；
            // abort 模式照旧下发超时，让后端到点自动打断并连整组子进程一起结束。
            ...(alertOnly ? {} : { timeout: timeout ?? defaultTimeoutSeconds }),
            env: spawnContext.env,
          });
          exitCode = result.exitCode;
          // 自定义后端没理 signal 也要按叫停/静默卡死算。
          if (stoppedBySuperior) throw new Error('aborted by superior');
          if (silentStalled) throw new Error('aborted');
        } catch (err) {
          const snapshot = await finishOutput();
          const { text } = formatOutput(snapshot, '');
          if (stoppedBySuperior) {
            const guidance = superiorGuidance ? `\n上级指导意见：${superiorGuidance}` : '';
            throw new Error(
              appendStatus(text, `此命令已由上级叫停，禁止原样重跑同一命令${guidance}`),
              { cause: err },
            );
          }
          if (silentStalled) {
            throw new Error(
              appendStatus(
                text,
                `${silentMinutes} 分钟没有输出，可能卡死，已停；禁止原样重跑同一命令`,
              ),
              { cause: err },
            );
          }
          if (err instanceof Error && err.message === 'aborted') {
            throw new Error(appendStatus(text, 'Command aborted；禁止原样重跑同一命令'), {
              cause: err,
            });
          }
          if (err instanceof Error && err.message.startsWith('timeout:')) {
            const timeoutSecs = err.message.split(':')[1];
            const elapsedSeconds = Math.round((performance.now() - startedAt) / 100) / 10;
            // 超时提示要交代三件事：跑了多久被停、怎么改小范围、真需要更久怎么办。
            let status = `Command timed out after ${elapsedSeconds} seconds (limit ${timeoutSecs}s); the whole process tree it started was stopped. Narrow the search scope (search one specific directory instead of the repository root) or split the command into smaller ones. If it really needs longer, pass an explicit timeout in seconds.`;
            if (err instanceof ShellTimeoutError && err.shellExit) {
              // Both facts matter: the command's real result, and that its background processes
              // were still writing output when the timeout hit (#11613).
              status += `. The shell exited with code ${err.shellExit.exitCode} after ${err.shellExit.afterSeconds} seconds, but background processes it started kept writing output until the timeout.`;
            }
            throw new Error(appendStatus(text, `${status}；禁止原样重跑同一命令`), {
              cause: err,
            });
          }
          const systemCause = systemResourceFailure({ error: err, output: text });
          if (systemCause !== undefined) {
            fireAlert('system', `${SYSTEM_RESOURCE_FAILURE_TEXT}：${systemCause}`);
            throw new Error(
              appendStatus(
                `${SYSTEM_RESOURCE_FAILURE_TEXT}：${systemCause}`,
                appendStatus(text, errorMessageOf(err)),
              ),
              { cause: err },
            );
          }
          throw err;
        }

        const snapshot = await finishOutput();
        const { text: outputText, details } = formatOutput(snapshot);
        if (exitCode === null) {
          throw new Error(appendStatus(outputText, 'Command terminated without an exit code'));
        }
        const wallTimeSeconds = Math.round((performance.now() - startedAt) / 100) / 10;
        const fullOutput = await output.readFullOutput(STRUCTURED_OUTPUT_MAX_BYTES);
        const structuredContent: BashToolOutput = {
          output: fullOutput.content,
          truncated: fullOutput.truncated,
          ...(fullOutput.truncated && snapshot.fullOutputPath
            ? { full_output_path: snapshot.fullOutputPath }
            : {}),
          exit_code: exitCode,
          wall_time_seconds: wallTimeSeconds,
        };
        if (exitCode !== 0) {
          const systemCause = systemResourceFailure({ exitCode, output: outputText });
          if (systemCause !== undefined) {
            fireAlert('system', `${SYSTEM_RESOURCE_FAILURE_TEXT}：${systemCause}`);
          }
          const failedText = appendStatus(outputText, `Command exited with code ${exitCode}`);
          return {
            content: [
              {
                type: 'text',
                text:
                  systemCause === undefined
                    ? failedText
                    : appendStatus(`${SYSTEM_RESOURCE_FAILURE_TEXT}：${systemCause}`, failedText),
              },
            ],
            details,
            structuredContent,
            isError: true,
          };
        }
        return { content: [{ type: 'text', text: outputText }], details, structuredContent };
      } finally {
        clearUpdateTimer();
        if (silentTimer) clearTimeout(silentTimer);
        if (silentRepeatTimer) clearInterval(silentRepeatTimer);
        if (timeoutTimer) clearTimeout(timeoutTimer);
        if (timeoutRepeatTimer) clearInterval(timeoutRepeatTimer);
        if (signal) signal.removeEventListener('abort', abortFromCaller);
        if (commandControl && commandControl.stopCurrent === stopFn) {
          delete commandControl.stopCurrent;
        }
        if (slotLease) await slotLease.release();
      }
    },
  };
}

const bashToolConfig: ShellToolConfig = {
  name: 'bash',
  label: 'bash',
  shellName: 'bash',
  prompt: '$',
  promptSnippet: bashToolSystemPromptContribution.snippet,
  promptGuidelines: bashToolSystemPromptContribution.guidelines,
  tempFilePrefix: 'feng-bash',
};

export function createBashToolDefinition(
  cwd: string,
  options?: BashToolOptions,
): ToolDefinition<typeof bashSchema, BashToolDetails | undefined> {
  return createShellToolDefinition(cwd, bashToolConfig, options);
}

export function createBashTool(
  cwd: string,
  options?: BashToolOptions,
): TypeBoxAgentTool<typeof bashSchema> {
  const definition = createBashToolDefinition(cwd, options);
  const tool = wrapToolDefinition(definition);
  Object.assign(tool, {
    promptSnippet: definition.promptSnippet,
    promptGuidelines: definition.promptGuidelines,
  });
  return tool;
}
