import type { MemoryHomeChoiceResult, MemoryHomeState } from '@feng/contracts';

/**
 * 第一次打开时「问记忆接在哪 → 要不要建空白的」：后台刚连上时记忆插件可能还没装好，问不到不算失败，
 * 隔几秒再问，几次都问不到才说查不到；只有确实要建（needsChoice）又建不成，才叫人去重选。
 */

/** 问不到状态时隔多久再问：2 秒、5 秒、10 秒，共再问三次。 */
export const HOME_RETRY_DELAYS_MS: readonly number[] = [2000, 5000, 10_000];

export type HomeOutcome =
  /** 已经接好了，不用出卡。 */
  | { readonly kind: 'ready' }
  /** 刚建好空白的，出卡说记在哪。 */
  | { readonly kind: 'created'; readonly dir: string }
  /** 几次都问不到状态：出「暂时查不到」和「再试一次」，不叫人重选。 */
  | { readonly kind: 'unknown' }
  /** 确实要建、又没建成：叫人去记忆页的设置里重选。 */
  | { readonly kind: 'create-failed'; readonly reason: string };

export interface HomeDeps {
  readonly getState: () => Promise<MemoryHomeState>;
  readonly createBlank: () => Promise<MemoryHomeChoiceResult>;
  readonly wait: (ms: number) => Promise<void>;
  /** 卡片卸了就别再往下做。 */
  readonly alive: () => boolean;
  readonly reasonOf: (error: unknown) => string;
}

/** 走一遍：问到为止（最多再问三次），要建就建。卡片卸了回 null。 */
export async function settleMemoryHome(
  deps: HomeDeps,
  delays: readonly number[] = HOME_RETRY_DELAYS_MS,
): Promise<HomeOutcome | null> {
  let state: MemoryHomeState | null = null;
  for (let attempt = 0; attempt <= delays.length; attempt += 1) {
    try {
      state = await deps.getState();
      break;
    } catch {
      const delay = delays[attempt];
      if (delay === undefined) break;
      await deps.wait(delay);
      if (!deps.alive()) return null;
    }
  }
  if (!deps.alive()) return null;
  if (state === null) return { kind: 'unknown' };
  if (!state.needsChoice) return { kind: 'ready' };
  try {
    const result = await deps.createBlank();
    if (!deps.alive()) return null;
    return result.ok
      ? { kind: 'created', dir: result.dir ?? state.dir }
      : { kind: 'create-failed', reason: result.reason ?? '没收到原因' };
  } catch (error: unknown) {
    return deps.alive() ? { kind: 'create-failed', reason: deps.reasonOf(error) } : null;
  }
}

/** 查不到状态时那句。 */
export const HOME_UNKNOWN_TEXT = '暂时查不到记忆文件夹的状态';

/** 建不成时那句：记忆的设置在记忆页右上角「设置」里。 */
export function homeCreateFailedText(reason: string): string {
  const trimmed = reason.trim().replace(/[。.！!；;，,\s]+$/u, '');
  return `没能建好记忆文件夹：${trimmed === '' ? '没收到原因' : trimmed}。到记忆页右上角「设置」里再选一次`;
}
