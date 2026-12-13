import type { Page } from '@playwright/test';

/**
 * 「启动页换真界面」那一下是真实导航：旧页面的执行上下文会被销毁，正在跑的
 * page.evaluate 会抛 Execution context was destroyed；导航完成后 preload 还没
 * 拿到握手结果时，桥自己会抛「基座还没连上」。这两类都只是「这一拍没取到值」，
 * 不该让用例直接判失败，等下一拍再取即可；其它错误必须原样抛出去。
 */
export function isBaseBridgeTransient(error: unknown): boolean {
  const text = String(error);
  return text.includes('Execution context was destroyed') || text.includes('基座还没连上');
}

/** 取一次值：撞上换界面导航或基座尚未连上时返回 undefined，别的报错照旧抛。 */
export async function evaluateOrSkip<TResult>(
  page: Page,
  pageFunction: () => TResult | Promise<TResult>,
): Promise<TResult | undefined> {
  try {
    return await page.evaluate(pageFunction);
  } catch (error) {
    if (isBaseBridgeTransient(error)) return undefined;
    throw error;
  }
}

/**
 * playwright 的 PageFunction 会把入参类型过一遍 Unboxed<Arg>，带泛型入参时
 * 函数签名没法直接赋进去，所以在帮手内部把这一条调用签名收窄一次。
 */
type EvaluateWithArg<TArg, TResult> = (
  pageFunction: (arg: TArg) => TResult | Promise<TResult>,
  arg: TArg,
) => Promise<TResult>;

/**
 * 反复取值直到成功；重试次数用尽时把最后一次的错误原样抛出。
 * 外壳现在先出启动页再换真界面，握手最晚到 WINDOW_HANDSHAKE_GRACE_MS（5 秒）
 * 之后才发生，加上基座冷启动，5 秒预算正好卡在线上，故默认给到 15 秒。
 */
export async function evaluateWhenBaseReady<TArg, TResult>(
  page: Page,
  pageFunction: (arg: TArg) => TResult | Promise<TResult>,
  arg: TArg,
  options: { readonly attempts?: number; readonly intervalMs?: number } = {},
): Promise<TResult> {
  const evaluate = page.evaluate.bind(page) as unknown as EvaluateWithArg<TArg, TResult>;
  const attempts = options.attempts ?? 150;
  const intervalMs = options.intervalMs ?? 100;
  let lastError: unknown;
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    try {
      return await evaluate(pageFunction, arg);
    } catch (error) {
      lastError = error;
      if (!isBaseBridgeTransient(error)) throw error;
      await page.waitForTimeout(intervalMs);
    }
  }
  throw lastError instanceof Error ? lastError : new Error('等待基座连接超时');
}
