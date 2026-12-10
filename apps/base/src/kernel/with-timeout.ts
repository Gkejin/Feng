/** 插件装载超时：只不再等待，被包的 promise 仍在跑，调用方要自己收尾或接管。 */
export const HOST_START_TIMEOUT_MS = 10_000;
/** 超时插件在其余插件装完后的单次重装预算；比首装宽，给慢机器一次机会。 */
export const HOST_RETRY_START_TIMEOUT_MS = 30_000;
export const HOST_CALL_TIMEOUT_MS = 3000;
export const RESOURCE_RELEASE_TIMEOUT_MS = 500;
export const HOST_FIBER_DISPOSE_TIMEOUT_MS = 500;
/** 单个插件卸载的总预算，必须小于壳侧 SHUTDOWN_TIMEOUT_MS（3 秒强杀），否则等于没预算。 */
export const HOST_DISPOSE_BUDGET_MS = 2000;

export class PluginStartTimeoutError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PluginStartTimeoutError';
  }
}

export function isPluginStartTimeout(error: unknown): boolean {
  return error instanceof PluginStartTimeoutError;
}

export function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  let timer: NodeJS.Timeout | null = null;
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      reject(new PluginStartTimeoutError(`${label}超时（${ms}ms 内没返回）`));
    }, ms);
  });
  return Promise.race([promise, timeout]).finally(() => {
    if (timer !== null) {
      clearTimeout(timer);
    }
  });
}

/** 从总预算里取还能用的毫秒数，取不到就返回 0，调用方据此放弃这一步并留痕。 */
export function budgetLeft(deadlineAt: number, cap: number): number {
  return Math.max(0, Math.min(cap, deadlineAt - Date.now()));
}
