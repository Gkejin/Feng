/**
 * 执行条没成那一步的两种重跑（按改过的这一步重跑、整轮重跑）共用一道闸：
 * 上一次重跑还没回话时再点不发，免得连点跑两遍；回话了（成或不成）才放开。
 * 闸跟「回到这句之前」是同一个做法（restore-gate.ts）。
 */
import { restoreGate } from './restore-gate';

export interface RerunSender {
  /** 发出去了回那次的等待；闸关着回 null，什么都没发。 */
  readonly rerun: (
    sessionId: string,
    stepId: string,
    patch: Record<string, unknown>,
  ) => Promise<void> | null;
  readonly rerunAll: (sessionId: string) => Promise<void> | null;
}

export function rerunSender(
  command: (payload: Record<string, unknown>) => Promise<unknown>,
): RerunSender {
  const gate = restoreGate();
  return {
    rerun: (sessionId, stepId, patch) =>
      gate(async () => {
        await command({ op: 'rerun', sessionId, stepId, patch });
      }),
    rerunAll: (sessionId) =>
      gate(async () => {
        await command({ op: 'rerunAll', sessionId });
      }),
  };
}
