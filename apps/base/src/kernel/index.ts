import type { Context } from '@deepseek-ai/cordis';

export interface Kernel {
  readonly ctx: Context;
  dispose(): Promise<void>;
}

export async function createKernel(): Promise<Kernel> {
  // 快照包是 ESM-only；基座仍是 CJS，动态 import 避免混用两套发射方式。
  const { Context: CordisContext } = await import('@deepseek-ai/cordis');
  const ctx = new CordisContext();
  return {
    ctx,
    dispose: () => ctx.fiber.dispose(),
  };
}
