import { spawn, spawnSync, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { open } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import type { Context } from '@deepseek-ai/cordis';
import type {
  Disposable,
  ExecRunOptions,
  ExecRunResult,
  PluginEventTarget,
  PluginResourceCounts,
  PluginResourceKind,
  PluginResources,
} from '@feng/contracts';
import { EXEC_OUTPUT_LIMIT_BYTES, EXEC_TRUNCATED_MARKER } from '@feng/contracts';
import type { SlotService } from './services';
import { assertLoopbackAddress } from '../request-guard';
import { log as baseLog } from '../log';
import {
  HOST_DISPOSE_BUDGET_MS,
  RESOURCE_RELEASE_TIMEOUT_MS,
  budgetLeft,
  withTimeout,
} from './with-timeout';

export type ResourceKind = PluginResourceKind;
export type ResourceCounts = PluginResourceCounts;
export type NativeEventTarget = PluginEventTarget;
export type { PluginResources };

/** 按字节收输出，超限截断并留一句标记；文本按完整码点截，不切出半个 UTF-8 字符。 */
class OutputCollector {
  private text = '';
  private truncated = false;
  private readonly limit: number;

  constructor(limit = EXEC_OUTPUT_LIMIT_BYTES) {
    this.limit = limit;
  }

  push(chunk: string | Buffer): void {
    if (this.truncated) {
      return;
    }
    this.text += typeof chunk === 'string' ? chunk : chunk.toString('utf8');
    const bytes = Buffer.from(this.text, 'utf8');
    if (bytes.length > this.limit) {
      this.text = bytes
        .subarray(0, this.limit)
        .toString('utf8')
        .replace(/\uFFFD$/, '');
      this.truncated = true;
    }
  }

  finish(): string {
    return this.truncated ? `${this.text}${EXEC_TRUNCATED_MARKER}` : this.text;
  }
}

function waitForExit(child: ChildProcessWithoutNullStreams): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) {
    return Promise.resolve();
  }
  return new Promise<void>((resolve) => {
    child.once('exit', () => resolve());
    child.once('error', () => resolve());
  });
}

/**
 * 结束整棵进程树：Windows 用 taskkill /PID /T /F，POSIX 给子进程建组后杀整个组。
 * 强杀命令自己失败（PID 已退、没权限、找不到 taskkill 等）就退回 child.kill()，
 * 不抛错——超时和卸载收尾抛错会打断其余资源回收。
 */
function killProcessTree(child: ChildProcessWithoutNullStreams): void {
  const pid = child.pid;
  if (pid === undefined) {
    child.kill();
    return;
  }
  if (process.platform === 'win32') {
    try {
      const result = spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], {
        windowsHide: true,
        stdio: 'ignore',
      });
      if (result.error || result.status !== 0) {
        child.kill();
      }
    } catch {
      child.kill();
    }
    return;
  }
  try {
    // spawn 时 detached 让子进程当组长，负 pid 就是整组。
    process.kill(-pid, 'SIGKILL');
  } catch {
    child.kill();
  }
}

/**
 * 起一条不经 shell 的受控命令：登记进台账，等 close 拿退出码；
 * 超时或调用方 dispose 都由这里结束进程并清掉计时器。
 */
function startExec(
  command: string,
  args: readonly string[],
  options: ExecRunOptions | undefined,
  register: (kill: () => Promise<void>) => Disposable,
): Promise<ExecRunResult> {
  const child = spawn(command, [...args], {
    shell: false,
    windowsHide: true,
    // POSIX 上建独立进程组，超时/卸载时按负 pid 杀整组；Windows 走 taskkill /T /F。
    ...(process.platform === 'win32' ? {} : { detached: true }),
    ...(options?.cwd === undefined ? {} : { cwd: options.cwd }),
    env: { ...process.env, ...(options?.env ?? {}) },
  });
  const stdout = new OutputCollector();
  const stderr = new OutputCollector();
  child.stdout.setEncoding('utf8');
  child.stderr.setEncoding('utf8');
  child.stdout.on('data', (chunk: string) => stdout.push(chunk));
  child.stderr.on('data', (chunk: string) => stderr.push(chunk));

  let finish!: (result: ExecRunResult) => void;
  const run = new Promise<ExecRunResult>((resolve) => {
    finish = resolve;
  });
  let timedOut = false;
  let done = false;
  let timer: NodeJS.Timeout | null = null;

  const settle = (): void => {
    if (done) {
      return;
    }
    done = true;
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
    finish({
      // 到点强杀（taskkill /F、整组 SIGKILL）时子进程不是正常退出，Node 报出的退出码可能是
      // TerminateProcess 写的值，照旧统一成 null，和之前只 kill 直接子进程时一致。
      code: timedOut ? null : child.exitCode,
      stdout: stdout.finish(),
      stderr: stderr.finish(),
      timedOut,
    });
  };

  child.on('error', (error: Error) => {
    stderr.push(`\n${error.message}`);
  });
  child.on('close', () => settle());

  const timeoutMs = options?.timeoutMs;
  if (typeof timeoutMs === 'number' && Number.isFinite(timeoutMs) && timeoutMs > 0) {
    timer = setTimeout(() => {
      timedOut = true;
      killProcessTree(child);
    }, timeoutMs);
  }

  const abort = async (): Promise<void> => {
    if (done) {
      return;
    }
    killProcessTree(child);
    await waitForExit(child);
  };
  const disposable = register(abort);
  void run.finally(() => {
    void disposable.dispose();
  });

  // 子进程可能还没读输入就退出了（命令秒退、找不到程序），这时往 stdin 写会报 EPIPE；
  // 输入写不进去不影响结果，退出码和输出照常由 close 收，不能让这个错误没人接、把整个基座带崩。
  child.stdin.on('error', () => undefined);
  child.stdin.end(options?.input ?? '');
  return run;
}

/** 一轮回收的时间约束：单项最多 perItemMs，整轮不超过 deadlineAt。 */
export interface ReleaseBudget {
  readonly perItemMs?: number;
  readonly deadlineAt?: number;
}

export interface ResourceLedger {
  readonly pluginId: string;
  add(kind: ResourceKind, release: () => void | Promise<void>): Disposable;
  counts(): ResourceCounts;
  releaseAll(budget?: ReleaseBudget): Promise<void>;
}

interface LedgerEntry {
  readonly kind: ResourceKind;
  readonly release: () => void | Promise<void>;
}

export function createResourceLedger(
  pluginId: string,
  log: (message: string) => void,
): ResourceLedger {
  const entries: LedgerEntry[] = [];

  function countOf(kind: ResourceKind): number {
    return entries.filter((entry) => entry.kind === kind).length;
  }

  function counts(): ResourceCounts {
    const timer = countOf('timer');
    const listener = countOf('listener');
    const child = countOf('child');
    const file = countOf('file');
    const slot = countOf('slot');
    const service = countOf('service');
    const port = countOf('port');
    return { timer, listener, child, file, slot, service, port, total: entries.length };
  }

  function forget(entry: LedgerEntry): void {
    const index = entries.indexOf(entry);
    if (index >= 0) {
      entries.splice(index, 1);
    }
  }

  return {
    pluginId,
    add(kind, release) {
      const entry: LedgerEntry = { kind, release };
      entries.push(entry);
      let disposed = false;
      return {
        dispose: async () => {
          if (disposed) {
            return;
          }
          disposed = true;
          forget(entry);
          await release();
        },
      };
    },
    counts,
    /**
     * 逆序逐个释放：单项抛错或超时都只记一笔接着往下走，末尾汇总抛 AggregateError。
     * 预算用完后没轮到的项留在账上不删，让 counts() 仍能量出漏了几项（13-03 回零验收）。
     */
    async releaseAll(budget: ReleaseBudget = {}) {
      const perItemMs = budget.perItemMs ?? RESOURCE_RELEASE_TIMEOUT_MS;
      const deadlineAt = budget.deadlineAt ?? Date.now() + HOST_DISPOSE_BUDGET_MS;
      const pending = [...entries].reverse();
      const errors: Error[] = [];
      for (const [index, entry] of pending.entries()) {
        const ms = budgetLeft(deadlineAt, perItemMs);
        if (ms <= 0) {
          const skipped = pending.length - index;
          errors.push(new Error(`还有 ${skipped} 项资源没轮到释放`));
          log(`插件 ${pluginId} 卸载预算用完，还有 ${skipped} 项资源没轮到释放，仍记在账上。`);
          break;
        }
        try {
          await withTimeout(
            Promise.resolve().then(entry.release),
            ms,
            `插件 ${pluginId} 的 ${entry.kind} 资源回收`,
          );
          forget(entry);
        } catch (error: unknown) {
          const wrapped = error instanceof Error ? error : new Error(String(error));
          errors.push(new Error(`${wrapped.message}；仍记在账上，没释放`));
          log(
            `插件 ${pluginId} 的 ${entry.kind} 资源没释放干净：${wrapped.message}，仍记在账上，没释放`,
          );
        }
      }
      if (errors.length > 0) {
        throw new AggregateError(errors, `插件 ${pluginId} 有 ${errors.length} 项资源没释放干净`);
      }
    },
  };
}

export function createPluginResources(
  ledger: ResourceLedger,
  options: { slots: SlotService; ctx: Context; pluginDir: string; dataDir: string },
): PluginResources {
  return {
    timer: {
      setInterval(callback: () => void, ms: number): Disposable {
        const id = setInterval(callback, ms);
        return ledger.add('timer', () => {
          clearInterval(id);
        });
      },
      setTimeout(callback: () => void, ms: number): Disposable {
        const id = setTimeout(callback, ms);
        return ledger.add('timer', () => {
          clearTimeout(id);
        });
      },
    },
    listener: {
      on(
        target: NativeEventTarget,
        event: string,
        handler: (payload: unknown) => void,
      ): Disposable {
        target.on(event, handler);
        return ledger.add('listener', () => {
          const result = target.off(event, handler);
          // 异步退订要等到落地才算真退掉；同步退订直接返回。
          return result instanceof Promise ? result.then(() => undefined) : undefined;
        });
      },
    },
    child: {
      spawn(command: string, args: readonly string[]): Disposable & { pid: number | null } {
        // windowsHide：插件起的控制台程序不许在用户桌面上弹窗。
        const child = spawn(command, [...args], { windowsHide: true });
        child.on('error', (error: Error) => {
          baseLog.error('base:resources', `插件 ${ledger.pluginId} 的子进程出错：${error.message}`);
        });
        const disposable = ledger.add('child', () => {
          child.kill();
        });
        return { ...disposable, pid: child.pid ?? null };
      },
    },
    exec: {
      run(
        command: string,
        args: readonly string[],
        options?: ExecRunOptions,
      ): Promise<ExecRunResult> {
        return startExec(command, args, options, (abort) => ledger.add('child', abort));
      },
    },
    job: {
      async spawn(command, args, options) {
        const { spawnInJob } = await import('../../../../packages/job-object/index.mjs');
        const handle = await spawnInJob(command, [...args], {
          ...(options?.cwd === undefined ? {} : { cwd: options.cwd }),
          ...(options?.env === undefined ? {} : { env: options.env }),
        });
        const disposable = ledger.add('child', () => handle.dispose());
        return { ...handle, dispose: () => disposable.dispose() };
      },
    },
    file: {
      async open(path: string): Promise<Disposable & { write(text: string): Promise<void> }> {
        const handle = await open(path, 'a');
        const disposable = ledger.add('file', () => handle.close());
        return {
          ...disposable,
          write: (text: string) => handle.writeFile(text, 'utf8'),
        };
      },
    },
    pluginDir: options.pluginDir,
    dataDir: options.dataDir,
    slot: {
      inject(slot: string, render: () => void): Disposable {
        const mounted = options.slots.inject(slot, ledger.pluginId, render);
        return ledger.add('slot', () => mounted.dispose());
      },
    },
    net: {
      async listen(host: string, port: number): Promise<Disposable & { port: number }> {
        // 插件申请端口也只许绑回环：传 0.0.0.0 这类地址直接抛 AppError，端口一次都不开。
        const listenHost = assertLoopbackAddress(
          host,
          'plugin-listen-not-loopback',
          `插件 ${ledger.pluginId} 的网络监听`,
        );
        const server: Server = createServer();
        await new Promise<void>((resolve, reject) => {
          server.once('error', reject);
          server.listen(port, listenHost, () => {
            server.off('error', reject);
            resolve();
          });
        });
        const address = server.address();
        if (address === null || typeof address === 'string') {
          throw new Error('插件申请端口失败：拿不到监听地址');
        }
        const disposable = ledger.add('port', () => {
          server.closeAllConnections();
          return new Promise<void>((resolve, reject) => {
            server.close((error) => (error ? reject(error) : resolve()));
          });
        });
        return { ...disposable, port: address.port };
      },
    },
    provide(name: string, value: unknown): Disposable {
      if (name.trim() === '' || name.includes(':')) {
        throw new Error(`插件 ${ledger.pluginId} 的服务名不能带命名空间：${name}`);
      }
      const qualified = `${ledger.pluginId}:${name}`;
      const stopProvide = options.ctx.provide(qualified, value);
      return ledger.add('service', () => stopProvide());
    },
  };
}
