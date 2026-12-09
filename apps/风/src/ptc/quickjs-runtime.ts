// 真运行时：quickjs-emscripten 的同步 WASM 运行时。默认 QuickJS 里没有文件、网络、require/process，
// 模型代码只能通过宿主挂进去的工具绑定做事；工具调用仍由 run_code 的桥接进风现有实现。
import { getQuickJS } from 'quickjs-emscripten';
import type { QuickJSContext, QuickJSDeferredPromise, QuickJSHandle } from 'quickjs-emscripten';
import type { PtcRuntime } from './types.ts';

/** 单个 QuickJS 堆的上限。超了 QuickJS 会抛 InternalError，这里转成中文报错。 */
export const DEFAULT_MEMORY_LIMIT_BYTES = 64 * 1024 * 1024;

export interface QuickJsRuntimeOptions {
  memoryLimitBytes?: number;
}

let modulePromise: ReturnType<typeof getQuickJS> | undefined;

function quickJsModule() {
  modulePromise ??= getQuickJS();
  return modulePromise;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** QuickJS 的内部错误映射成能直接交回对话的说明。 */
function describeVmError(message: string): string {
  if (/interrupted/i.test(message)) return `程序执行被中断（总时限或取消）：${message}`;
  // 只认 QuickJS 自己报内存的那几句；不能见 memory 就算：路径里带 Memory 的报错
  // （2026-11-24 到 26 日风的会话里，ENOENT …\Ai-Memory\… 被当成超内存）会让模型对着假原因重试。
  if (/\bout of memory\b|string too long|allocation failed/i.test(message)) {
    return `程序超出内存上限：${message}`;
  }
  return message;
}

/** 从 QuickJS 错误句柄里取可读文字。 */
function errorText(context: QuickJSContext, handle: QuickJSHandle): string {
  const dumped: unknown = context.dump(handle);
  if (typeof dumped === 'string') return dumped;
  if (typeof dumped === 'object' && dumped !== null) {
    const record = dumped as { stack?: unknown; message?: unknown; name?: unknown };
    if (typeof record.stack === 'string') return record.stack;
    if (typeof record.message === 'string') {
      return typeof record.name === 'string' ? `${record.name}: ${record.message}` : record.message;
    }
  }
  return String(dumped);
}

/**
 * 建一个真运行时。每次 run 都新建 runtime/context，跑完 dispose；模型代码不跨调用留状态。
 * 总时限、中断信号在 runtime 层生效；工具调用的子时限由 run_code 的桥负责。
 */
export function createQuickJsRuntime(options: QuickJsRuntimeOptions = {}): PtcRuntime {
  const memoryLimitBytes = options.memoryLimitBytes ?? DEFAULT_MEMORY_LIMIT_BYTES;

  return {
    async run(request) {
      const QuickJS = await quickJsModule();
      const runtime = QuickJS.newRuntime();
      const initialDeadline = Date.now() + request.timeoutMs;
      // alert_only（上级接入）下到时限只预警、不中止：运行时不按时限收工，只认外部中断信号。
      // 不然到点退出主循环后，收尾要等还没结束的子调用（alert_only 下它们也不会被掐断），会一直卡在收尾。
      const alertOnly = request.watchMode === 'alert_only';
      const currentDeadline = () =>
        alertOnly ? Number.POSITIVE_INFINITY : (request.getDeadlineMs?.() ?? initialDeadline);
      runtime.setMemoryLimit(memoryLimitBytes);
      runtime.setInterruptHandler(() => request.signal.aborted || Date.now() >= currentDeadline());
      const context = runtime.newContext();
      const disposables: { dispose(): void }[] = [];
      const deferreds: QuickJSDeferredPromise[] = [];
      const pending = new Set<Promise<void>>();
      let done = false;
      let failure: string | undefined;

      const keep = <T extends { dispose(): void }>(value: T): T => {
        disposables.push(value);
        return value;
      };

      /** 还在等的 sleep：程序收工或被掐断时一起叫醒，不让一个没 await 的定时器拖住收尾。 */
      const sleepers = new Set<() => void>();

      /** sleep(ms)：宿主那边真等，等的时间算在整段程序的时限里，到截止时间就不再多等。 */
      const deferredSleep = (ms: number): QuickJSHandle => {
        const deferred = context.newPromise();
        deferreds.push(deferred);
        const waitMs = Math.max(
          0,
          Math.min(Number.isFinite(ms) ? ms : 0, currentDeadline() - Date.now()),
        );
        const work = new Promise<void>((resolve) => {
          const wake = () => {
            clearTimeout(timer);
            request.signal.removeEventListener('abort', wake);
            sleepers.delete(wake);
            resolve();
          };
          const timer = setTimeout(wake, waitMs);
          request.signal.addEventListener('abort', wake, { once: true });
          sleepers.add(wake);
        }).then(() => {
          deferred.resolve();
        });
        const tracked = work.finally(() => pending.delete(tracked));
        pending.add(tracked);
        return deferred.handle;
      };

      /** 把宿主 Promise 包成 QuickJS Promise；resolved 值是 JSON 字符串，VM 侧再 JSON.parse。 */
      const deferredToolCall = (name: string, argsJson: string): QuickJSHandle => {
        const deferred = context.newPromise();
        deferreds.push(deferred);
        const binding = request.tools[name];
        const work = (async () => {
          let valueText: string;
          try {
            if (!binding) throw new Error(`没有绑定工具 ${name}`);
            const args = JSON.parse(argsJson) as Record<string, unknown>;
            const output = await binding(args, request.signal);
            valueText = JSON.stringify(output);
          } catch (error) {
            const rejectText = context.newString(errorMessage(error));
            try {
              deferred.reject(rejectText);
            } finally {
              rejectText.dispose();
            }
            return;
          }
          const resolveText = context.newString(valueText);
          try {
            deferred.resolve(resolveText);
          } finally {
            resolveText.dispose();
          }
        })();
        const tracked = work.finally(() => pending.delete(tracked));
        pending.add(tracked);
        return deferred.handle;
      };

      try {
        const invoke = keep(
          context.newFunction('__invoke', (nameHandle, jsonHandle) =>
            deferredToolCall(context.getString(nameHandle), context.getString(jsonHandle)),
          ),
        );
        const inspect = keep(
          context.newFunction('__inspect', (jsonHandle) => {
            request.inspect(JSON.parse(context.getString(jsonHandle)));
          }),
        );
        const doneFn = keep(
          context.newFunction('__done', () => {
            done = true;
          }),
        );
        const failFn = keep(
          context.newFunction('__fail', (messageHandle) => {
            failure = context.getString(messageHandle);
          }),
        );
        const sleepFn = keep(
          context.newFunction('__sleep', (msHandle) => deferredSleep(context.getNumber(msHandle))),
        );
        context.setProp(context.global, '__invoke', invoke);
        context.setProp(context.global, '__inspect', inspect);
        context.setProp(context.global, '__done', doneFn);
        context.setProp(context.global, '__fail', failFn);
        context.setProp(context.global, '__sleep', sleepFn);

        const bindings = Object.keys(request.tools)
          .map(
            (name) =>
              `globalThis[${JSON.stringify(name)}] = (args) => __invoke(${JSON.stringify(name)}, JSON.stringify(args)).then(JSON.parse);`,
          )
          .join('\n');
        const program = [
          // 一个值交一次：交回时字符串能原样写进对话，不再整组包成 JSON 数组。
          'globalThis.inspect = (...values) => { for (const value of values) { const json = JSON.stringify(value); __inspect(json === undefined ? "null" : json); } };',
          // 模型照 Node 的习惯写 console.log、setTimeout（2026-11-24 到 26 日风的会话里各报过「没定义」）：
          // console 的几种写法都当 inspect；setTimeout 和 sleep 由宿主真等，等的时间算在总时限里。
          'globalThis.console = { log: inspect, info: inspect, warn: inspect, error: inspect, debug: inspect };',
          'globalThis.sleep = (ms) => __sleep(Number(ms) || 0);',
          'globalThis.setTimeout = (fn, ms, ...rest) => { sleep(ms).then(() => { if (typeof fn === "function") fn(...rest); }); return 0; };',
          bindings,
          '(async () => {',
          request.code,
          '\n__done();',
          '})().catch((error) => __fail(error && error.message ? String(error.message) : String(error)));',
        ].join('\n');

        const evaluated = context.evalCode(program, 'ptc-program.js');
        if (evaluated.error) {
          const message = errorText(context, evaluated.error);
          evaluated.dispose();
          return { ok: false, error: describeVmError(message) };
        }
        evaluated.dispose();

        // QuickJS 的 Promise 回调要由宿主驱动：先跑微任务，再等宿主工具调用完成，循环到程序结束。
        let abortTimer: ReturnType<typeof setTimeout> | undefined;
        let onAbort: (() => void) | undefined;
        try {
          while (
            !done &&
            failure === undefined &&
            !request.signal.aborted &&
            Date.now() < currentDeadline()
          ) {
            const jobs = runtime.executePendingJobs();
            if (jobs.error) {
              const message = errorText(context, jobs.error);
              jobs.dispose();
              return { ok: false, error: describeVmError(message) };
            }
            const jobCount = jobs.value;
            jobs.dispose();
            if (done || failure !== undefined) break;
            if (pending.size === 0) {
              if (jobCount === 0) {
                return {
                  ok: false,
                  error: '程序没有正常结束（没有待执行的工具调用，也没有交回完成信号）',
                };
              }
              continue;
            }

            const stopped = new Promise<never>((_resolve, reject) => {
              if (request.signal.aborted) {
                reject(new Error('程序已被中断'));
                return;
              }
              onAbort = () => reject(new Error('程序已被中断'));
              request.signal.addEventListener('abort', onAbort, { once: true });
              const deadlineError = () => new Error(`程序执行超过 ${request.timeoutMs}ms 总时限`);
              // 并行的长命令可能在等待期间把截止时间往后推；旧定时器到点时先重读，再决定重摆。
              const armDeadlineTimer = () => {
                const remainingMs = currentDeadline() - Date.now();
                // 没有时限（alert_only）就不摆定时器：setTimeout 收到无穷大会当成立刻到点，变成空转。
                if (!Number.isFinite(remainingMs)) return;
                if (remainingMs <= 0) {
                  reject(deadlineError());
                  return;
                }
                abortTimer = setTimeout(() => {
                  if (Date.now() >= currentDeadline()) reject(deadlineError());
                  else armDeadlineTimer();
                }, remainingMs);
              };
              armDeadlineTimer();
            });
            try {
              await Promise.race([...pending, stopped]);
            } finally {
              if (abortTimer !== undefined) clearTimeout(abortTimer);
              if (onAbort) request.signal.removeEventListener('abort', onAbort);
              abortTimer = undefined;
              onAbort = undefined;
            }
          }
        } finally {
          if (abortTimer !== undefined) clearTimeout(abortTimer);
          if (onAbort) request.signal.removeEventListener('abort', onAbort);
        }

        if (request.signal.aborted) return { ok: false, error: '程序已被中断' };
        if (Date.now() >= currentDeadline() && !done) {
          return { ok: false, error: `程序执行超过 ${request.timeoutMs}ms 总时限` };
        }
        if (failure !== undefined) return { ok: false, error: describeVmError(failure) };
        if (!done) return { ok: false, error: '程序没有正常结束' };
        return { ok: true };
      } catch (error) {
        return { ok: false, error: describeVmError(errorMessage(error)) };
      } finally {
        // 先叫醒还在等的 sleep，再让已经发出的宿主工具调用收尾，最后释放 QuickJS 句柄；避免回调打到已 dispose 的 context。
        for (const wake of [...sleepers]) wake();
        await Promise.allSettled([...pending]);
        for (const deferred of deferreds) deferred.dispose();
        for (const disposable of disposables.reverse()) disposable.dispose();
        context.dispose();
        runtime.dispose();
      }
    },
  };
}
