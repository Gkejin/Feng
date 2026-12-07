import { constants } from 'node:fs';
import { access as fsAccess } from 'node:fs/promises';
import { constants as osConstants } from 'node:os';
import { spawn } from 'child_process';
import { type Static, Type } from 'typebox';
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
  guidelines: ['You can inspect PI_* environment variables for current model and session details.'],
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

/** Shared process execution used by the built-in shell tools. */
export function createLocalShellOperations(
  shellName: string,
  resolveShellConfig: () => ShellConfig,
): BashOperations {
  return {
    exec: async (command, cwd, { onData, signal, timeout, env }) => {
      const timeoutMs = resolveTimeoutMs(timeout);
      if (signal?.aborted) {
        throw new Error('aborted');
      }
      const shellConfig = resolveShellConfig();
      try {
        await fsAccess(cwd, constants.F_OK);
      } catch {
        throw new Error(
          `Working directory does not exist: ${cwd}\nCannot execute ${shellName} commands.`,
        );
      }

      const commandFromStdin = shellConfig.commandTransport === 'stdin';
      const child = spawn(
        shellConfig.shell,
        commandFromStdin ? shellConfig.args : [...shellConfig.args, command],
        {
          cwd,
          detached: process.platform !== 'win32',
          env: env ?? getShellEnv(),
          stdio: [commandFromStdin ? 'pipe' : 'ignore', 'pipe', 'pipe'],
          windowsHide: true,
        },
      );
      if (commandFromStdin) {
        child.stdin?.on('error', () => undefined);
        child.stdin?.end(command);
      }
      if (child.pid) trackDetachedChildPid(child.pid);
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
  return {
    name: config.name,
    label: config.label,
    description: `Execute a ${config.shellName} command in the current working directory. Returns stdout and stderr. Output is truncated to first and last ${SHELL_MAX_LINES} lines or ${SHELL_MAX_BYTES / 1024}KB total (whichever is hit first). If truncated, full output is saved to a temp file. Commands are stopped after ${defaultTimeoutSeconds} seconds unless an explicit timeout is given. 长命令两条限制：连续 ${DEFAULT_HEAVY_SILENT_MINUTES} 分钟没有输出会被停；一条命令最长 ${MAX_COMMAND_MINUTES} 分钟，超过 ${MAX_COMMAND_MINUTES} 分钟的拆成几条。跑长命令要前台跑、输出直接打到屏幕上，不重定向、不放后台、不接管道。When searching code, narrow the scope to a specific directory first instead of searching 参考源码/, 交接/ and node_modules/ together.`,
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
      let silentStalled = false;
      const armSilentTimer = () => {
        if (silentMinutes === undefined) return;
        if (silentTimer) clearTimeout(silentTimer);
        silentTimer = setTimeout(() => {
          silentStalled = true;
          // abort 会让本地执行后端把整组子进程一起结束。
          runController.abort();
        }, silentMinutes * 60_000);
      };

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
        let exitCode: number | null;
        try {
          const result = await ops.exec(execCommand, spawnContext.cwd, {
            onData: (data) => {
              handleData(data);
              armSilentTimer();
            },
            signal: runController.signal,
            // 调用方没传 timeout 时用默认值：全仓搜索这类命令必须能被自动打断。
            timeout: timeout ?? defaultTimeoutSeconds,
            env: spawnContext.env,
          });
          exitCode = result.exitCode;
          // 自定义后端没理 signal 也要按静默卡死算。
          if (silentStalled) throw new Error('aborted');
        } catch (err) {
          const snapshot = await finishOutput();
          const { text } = formatOutput(snapshot, '');
          if (silentStalled) {
            throw new Error(appendStatus(text, `${silentMinutes} 分钟没有输出，可能卡死，已停`), {
              cause: err,
            });
          }
          if (err instanceof Error && err.message === 'aborted') {
            throw new Error(appendStatus(text, 'Command aborted'), { cause: err });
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
            throw new Error(appendStatus(text, status), { cause: err });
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
          return {
            content: [
              {
                type: 'text',
                text: appendStatus(outputText, `Command exited with code ${exitCode}`),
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
        if (signal) signal.removeEventListener('abort', abortFromCaller);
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
