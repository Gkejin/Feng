import { execFile, fork, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import type { Readable } from 'node:stream';
import { join } from 'node:path';
import {
  AppError,
  HOST_ERROR_DISABLED,
  HOST_ERROR_GONE,
  HOST_ERROR_START_FAILED,
  HOST_ERROR_TIMEOUT,
  HOST_RESTART_BASE_MS,
  HOST_RESTART_MAX_ATTEMPTS,
  HOST_RESTART_MAX_MS,
  parseHostReady,
  withPluginSource,
  type HostEventMessage,
  type HostFailure,
  type PluginManifestLike,
  type PluginHost,
} from '@feng/contracts';
import { log as baseLog } from '../../log';
import { HOST_START_TIMEOUT_MS } from '../with-timeout';
import { createRpcClient, type RpcClient } from './rpc';

/** 优雅关停约定时间：prepare-dispose 发出后等这么久，超时直接 kill 并记「未优雅退出」。 */
export const HOST_PREPARE_DISPOSE_TIMEOUT_MS = 800;
/**
 * kill() 发出后等子进程真正退出的上限：dispose() 必须等到 exit 才能返回，
 * 否则机器忙时进程还没走完，测试/上层按 PID 探活会数到残留宿主；超时再强杀并记警告。
 */
export const HOST_EXIT_WAIT_TIMEOUT_MS = 2000;
/** 宿主入口用同一字面量经 host/event 发插件日志（避免子进程依赖构建产物）。 */
const HOST_EVENT_PLUGIN_LOG = 'plugin/log';

export interface UtilityProcessHostOptions {
  readonly pluginId: string;
  readonly pluginDir: string;
  readonly serverEntry: string;
  readonly dataDir: string;
  readonly inject: readonly string[];
  /** 宿主入口；默认仓库里的 plugins/plugin-host/main.ts（Node 24 直接跑 TS）。 */
  readonly hostEntry?: string;
  /** 清单展开后的只读路径；fork 时传给宿主进程，不给写权限。 */
  readonly readonlyAllow?: readonly string[];
  /** 超时后的强杀函数；默认在 Windows 上用 taskkill 连子进程树一起结束。 */
  readonly forceKillProcess?: (pid: number) => Promise<void>;
  /** 宿主启动超时；默认复用全局 HOST_START_TIMEOUT_MS（10 秒），可按需覆写。 */
  readonly startTimeoutMs?: number;
  /** 仅测试用：替换 fork，模拟kill后不肯退的子进程。 */
  readonly forkProcess?: typeof fork;
  readonly onEvent?: (event: string, payload: unknown) => void;
  readonly log?: (message: string) => void;
}

async function taskkillProcessTree(pid: number): Promise<void> {
  await new Promise<void>((resolve) => {
    // windowsHide：强杀插件宿主时不能在用户桌面上闪一下 taskkill 的黑窗。
    execFile('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true }, () => resolve());
  });
}

/** 供探针与测试观测宿主进程状态。 */
export interface ProcessHostState {
  readonly pid: number | null;
  readonly restarts: number;
  readonly disabled: boolean;
  readonly reason: string;
}

export interface UtilityProcessHost extends PluginHost {
  state(): ProcessHostState;
}

/**
 * 每插件一个宿主进程的实现。
 *
 * spike（M4-隔1）实测基座内不能 utilityProcess.fork，但 node:child_process.fork
 * 可用，fork→ready 中位 58ms、热重载中位 43ms，故用 child_process.fork 起宿主，
 * 达到同样的进程隔离效果。懒启动：第一次 invoke 才真正 fork；崩溃只重拉该插件，
 * 退避上限之后标为停用，不无限重启。
 */
export function createUtilityProcessHost(options: UtilityProcessHostOptions): UtilityProcessHost {
  const log =
    options.log ?? ((message: string): void => baseLog.warn('base:process-host', message));
  const forceKillProcess = options.forceKillProcess ?? taskkillProcessTree;
  const forkProcess = options.forkProcess ?? fork;
  const crashHandlers = new Set<(error: unknown) => void>();
  let manifest: PluginManifestLike | null = null;
  let child: ChildProcess | null = null;
  let rpc: RpcClient | null = null;
  let readyPromise: Promise<void> | null = null;
  let stopping = false;
  let disposed = false;
  let restarts = 0;
  let disabled = false;
  let reason = '';
  let restartTimer: NodeJS.Timeout | null = null;

  const hostEntry = options.hostEntry ?? join(options.pluginDir, '..', 'plugin-host', 'main.ts');

  function clearRestartTimer(): void {
    if (restartTimer !== null) {
      clearTimeout(restartTimer);
      restartTimer = null;
    }
  }

  function notifyCrash(error: unknown): void {
    for (const handler of [...crashHandlers]) {
      try {
        handler(error);
      } catch (handlerError: unknown) {
        log(`插件 ${options.pluginId} 的崩溃回调抛错：${String(handlerError)}`);
      }
    }
  }

  function handleEvent(event: HostEventMessage): void {
    // 隔5：插件日志走消息通道，基座统一从 log.ts 出口发，带插件编号前缀并过脱敏。
    if (event.event === HOST_EVENT_PLUGIN_LOG) {
      const payload: Record<string, unknown> =
        typeof event.payload === 'object' && event.payload !== null && !Array.isArray(event.payload)
          ? (event.payload as Record<string, unknown>)
          : {};
      const level = typeof payload['level'] === 'string' ? payload['level'] : 'info';
      const text = typeof payload['text'] === 'string' ? payload['text'] : '';
      log(`插件 ${options.pluginId} [${level}] ${text}`);
      return;
    }
    options.onEvent?.(event.event, withPluginSource(event.payload, options.pluginId));
  }

  /** stdout / stderr 不继承：逐行带插件编号前缀转给基座日志出口，顺带兜住绕过 console 的裸写。 */
  function forwardProcessOutput(stream: Readable | null, label: string): void {
    if (stream === null) {
      return;
    }
    stream.setEncoding('utf8');
    stream.on('data', (chunk: string) => {
      for (const line of chunk.split('\n')) {
        if (line.trim() !== '') {
          log(`插件 ${options.pluginId} ${label}: ${line}`);
        }
      }
    });
  }

  function launch(): Promise<void> {
    if (disabled) {
      return Promise.reject(
        new AppError(
          HOST_ERROR_DISABLED,
          `插件 ${options.pluginId} 连续崩溃 ${restarts} 次，已停用，不再重拉。`,
        ),
      );
    }
    if (readyPromise !== null) {
      return readyPromise;
    }
    const activeManifest = manifest;
    if (activeManifest === null) {
      return Promise.reject(
        new AppError(HOST_ERROR_START_FAILED, `插件 ${options.pluginId} 还没 start，不能 fork。`),
      );
    }

    readyPromise = new Promise<void>((resolve, reject) => {
      let settled = false;
      let startFailed = false;
      const env = { ...process.env, ELECTRON_RUN_AS_NODE: '1' };
      const spawned = forkProcess(
        hostEntry,
        [
          '--plugin-id',
          options.pluginId,
          '--plugin-dir',
          options.pluginDir,
          '--server-entry',
          options.serverEntry,
          '--data-dir',
          options.dataDir,
          '--inject',
          options.inject.join(','),
          '--provides',
          activeManifest.provides.join(','),
          '--readonly-allow',
          (options.readonlyAllow ?? []).join(','),
        ],
        // 隔5：stdout / stderr 不再直接继承，改走 pipe + 消息通道，由基座统一打前缀与脱敏。
        { stdio: ['ignore', 'pipe', 'pipe', 'ipc'], env, windowsHide: true },
      );
      child = spawned;
      forwardProcessOutput(spawned.stdout, 'stdout');
      forwardProcessOutput(spawned.stderr, 'stderr');
      const client = createRpcClient({
        send: (message: unknown) => {
          if (spawned.connected) {
            spawned.send(message as Parameters<typeof spawned.send>[0]);
          }
        },
        pluginId: options.pluginId,
        onEvent: handleEvent,
        onGap: (expected: number, actual: number) => {
          log(
            `插件 ${options.pluginId} 的事件序号断裂（期望 ${expected}，收到 ${actual}），重订阅一次。`,
          );
          void client.request('ctx:resubscribe').catch((error: unknown): void => {
            log(`插件 ${options.pluginId} 重订阅失败：${String(error)}`);
          });
        },
      });
      rpc = client;

      const startTimeoutMs = options.startTimeoutMs ?? HOST_START_TIMEOUT_MS;
      const timer = setTimeout(() => {
        if (!settled) {
          settled = true;
          log(
            `插件 ${options.pluginId} 的宿主 ${startTimeoutMs / 1000} 秒内没 ready，判为启动失败。`,
          );
          spawned.kill();
          reject(new AppError(HOST_ERROR_START_FAILED, `插件 ${options.pluginId} 宿主启动超时`));
        }
      }, startTimeoutMs);

      const onMessage = (message: unknown): void => {
        const ready = parseHostReady(message);
        if (ready !== null && ready.pluginId === options.pluginId) {
          if (!settled) {
            settled = true;
            clearTimeout(timer);
            // 同进程宿主在 start() 里就跑 apply；进程宿主懒到第一次 invoke 才 fork，
            // fork 好后先补发 start 让插件入口真跑起来；越权探针在这里就被挡下。
            void client.request('start').then(
              () => resolve(),
              (error: unknown) => {
                startFailed = true;
                spawned.kill();
                reject(
                  error instanceof AppError
                    ? error
                    : new AppError(
                        HOST_ERROR_START_FAILED,
                        `插件 ${options.pluginId} 启动失败：${String(error)}`,
                      ),
                );
              },
            );
          }
          return;
        }
        // ready 之后仍要持续把响应/事件喂给 RPC；ready 前回包也照收。
        client.receive(message);
      };
      spawned.on('message', onMessage);
      spawned.once('error', (error: Error) => {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          reject(
            new AppError(
              HOST_ERROR_START_FAILED,
              `插件 ${options.pluginId} 宿主起不来：${error.message}`,
            ),
          );
        }
      });
      spawned.once('exit', (code: number | null, signal: NodeJS.Signals | null) => {
        clearTimeout(timer);
        client.disconnect(`exit code=${code ?? 'null'} signal=${signal ?? 'null'}`);
        if (child === spawned) {
          child = null;
        }
        if (rpc === client) {
          rpc = null;
        }
        readyPromise = null;
        if (stopping || startFailed) {
          return;
        }
        // child_process 没有 Electron 的 app#child-process-gone 事件，这里按退出信号推断
        // 同样的 reason（oom / crashed / killed / normal-exit），让日志可 grep、可归因。
        const reasonCode =
          signal === 'SIGKILL' || signal === 'SIGABRT'
            ? 'oom'
            : signal !== null
              ? 'killed'
              : code === 0
                ? 'normal-exit'
                : 'crashed';
        const detail = `reason=${reasonCode} code=${code ?? 'null'} signal=${signal ?? 'null'}`;
        reason = detail;
        log(`插件 ${options.pluginId} 的宿主退出（${detail}），只重拉该插件。`);
        notifyCrash(new Error(`插件 ${options.pluginId} 宿主退出：${detail}`));
        if (restarts >= HOST_RESTART_MAX_ATTEMPTS) {
          disabled = true;
          log(`插件 ${options.pluginId} 重拉 ${restarts} 次后仍失败，标为已停用。`);
          return;
        }
        const delay = Math.min(HOST_RESTART_BASE_MS * 2 ** restarts, HOST_RESTART_MAX_MS);
        restarts += 1;
        clearRestartTimer();
        restartTimer = setTimeout(() => {
          restartTimer = null;
          if (!stopping && !disabled) {
            void launch().catch((error: unknown): void => {
              log(`插件 ${options.pluginId} 重拉失败：${String(error)}`);
            });
          }
        }, delay);
      });
    });
    return readyPromise;
  }

  return {
    pluginId: options.pluginId,
    start(nextManifest: PluginManifestLike): Promise<void> {
      manifest = nextManifest;
      disabled = false;
      restarts = 0;
      reason = '';
      // 懒启动：这里只记清单，不 fork；真正的进程在第一次 invoke 时才起。
      return Promise.resolve();
    },
    async invoke(channel: string, payload?: unknown): Promise<unknown> {
      if (disposed) {
        throw new AppError(
          HOST_ERROR_GONE,
          `插件 ${options.pluginId} 的宿主已关闭，调用 ${channel} 被拒。`,
        );
      }
      if (disabled) {
        throw new AppError(
          HOST_ERROR_DISABLED,
          `插件 ${options.pluginId} 已停用，调用 ${channel} 被拒。`,
        );
      }
      await launch();
      const active = rpc;
      if (active === null) {
        throw new AppError(HOST_ERROR_START_FAILED, `插件 ${options.pluginId} 的 RPC 还没就绪。`);
      }
      try {
        return await active.request(channel, payload);
      } catch (error: unknown) {
        // 死循环探针：RPC 超时说明该宿主卡住了，kill 它触发「只重拉该插件」，
        // 基座事件循环不受影响，调用方仍拿到带码的 AppError。
        if (error instanceof AppError && error.code === HOST_ERROR_TIMEOUT) {
          log(`插件 ${options.pluginId} 的 ${channel} 超时，kill 宿主并重拉该插件。`);
          const stuck = child;
          if (stuck !== null) {
            stuck.kill();
          }
        }
        throw error;
      }
    },
    async dispose(): Promise<void> {
      if (disposed) {
        return;
      }
      disposed = true;
      stopping = true;
      clearRestartTimer();
      const active = rpc;
      if (active !== null && child?.connected === true) {
        // 隔4：先让插件写盘并释放资源，约定时间内没确认 graceful 就强杀并留痕。
        let graceTimer: NodeJS.Timeout | null = null;
        const graceful = await Promise.race([
          active.request('prepare-dispose').then(
            (result: unknown): boolean =>
              typeof result === 'object' &&
              result !== null &&
              (result as Record<string, unknown>)['graceful'] === true,
            (error: unknown): boolean => {
              log(`插件 ${options.pluginId} 的 prepare-dispose 失败：${String(error)}`);
              return false;
            },
          ),
          new Promise<boolean>((resolveFlag) => {
            graceTimer = setTimeout(() => resolveFlag(false), HOST_PREPARE_DISPOSE_TIMEOUT_MS);
          }),
        ]);
        if (graceTimer !== null) {
          clearTimeout(graceTimer);
        }
        if (!graceful) {
          log(
            `插件 ${options.pluginId} 未优雅退出：prepare-dispose 在 ${HOST_PREPARE_DISPOSE_TIMEOUT_MS}ms 内没确认写盘完成，基座强杀宿主。`,
          );
        }
        active.disconnect('dispose');
      }
      const target = child;
      if (target !== null) {
        const pid = target.pid;
        // exit 可能早于这里的 kill 发生，先看 exitCode/signalCode，别白等一个已经走过的事件。
        if (target.exitCode === null && target.signalCode === null) {
          const exited = once(target, 'exit');
          target.kill();
          let timer: NodeJS.Timeout | undefined;
          try {
            await Promise.race([
              exited,
              new Promise<never>((_resolve, reject) => {
                timer = setTimeout(() => {
                  const error = new Error('exit wait timeout');
                  reject(error);
                }, HOST_EXIT_WAIT_TIMEOUT_MS);
              }),
            ]);
          } catch {
            log(
              `插件 ${options.pluginId} 的宿主进程 ${pid ?? '未知'} 在 ${HOST_EXIT_WAIT_TIMEOUT_MS}ms 内没退出，强杀进程树。`,
            );
            await forceKillProcess(pid ?? 0);
          } finally {
            if (timer !== undefined) {
              clearTimeout(timer);
            }
          }
        }
        child = null;
      }
      rpc = null;
      readyPromise = null;
    },
    onCrash(handler: (error: unknown) => void): () => void {
      crashHandlers.add(handler);
      return () => {
        crashHandlers.delete(handler);
      };
    },
    state(): ProcessHostState {
      return { pid: child?.pid ?? null, restarts, disabled, reason };
    },
  };
}

/** 把宿主侧回传的失败对象还原成 AppError，供调用方按码显示。 */
export function hostFailureToError(failure: HostFailure | undefined): Error {
  if (failure === undefined) {
    return new Error('宿主调用失败，没带回错误码');
  }
  return new AppError(failure.code, failure.message);
}
