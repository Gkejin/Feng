/** 内核统一的超时包装：超时只负责不再等待，被包的promise仍在跑，调用方要自己收尾。 */
export const HOST_START_TIMEOUT_MS = 10_000;
export const HOST_CALL_TIMEOUT_MS = 3000;
export const RESOURCE_RELEASE_TIMEOUT_MS = 500;
export const HOST_FIBER_DISPOSE_TIMEOUT_MS = 500;
/** 单个插件卸载的总预算，必须小于壳侧 SHUTDOWN_TIMEOUT_MS（3 秒强杀），否则等于没预算。 */
export const HOST_DISPOSE_BUDGET_MS = 2000;

export function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  let timer: NodeJS.Timeout | null = null;
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      reject(new Error(`${label}超时（${ms}ms 内没返回）`));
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
