export interface MachineE2ELock {
  readonly pid: number;
  /** 真正花在等待已有持锁进程上的时间，不含拿到锁后的工作。 */
  readonly waitedMs: number;
  release(): Promise<void>;
}

export interface AcquireMachineE2ELockOptions {
  readonly name?: string;
  readonly pollMs?: number;
  readonly logMs?: number;
  readonly timeoutMs?: number;
  readonly platform?: NodeJS.Platform;
  readonly label?: string;
}

export function acquireMachineE2ELock(
  options?: AcquireMachineE2ELockOptions,
): Promise<MachineE2ELock>;
export function releaseMachineE2ELock(): Promise<void>;

/** 仅供单测驱动排队记录；对应 e2eLock.mjs 的 __queueForTest。 */
export interface QueueRecord {
  readonly dir: string;
  readonly path: string;
  readonly pid: number;
  readonly enqueuedAt: number;
}

export interface RegisterQueueOptions {
  readonly beforeWrite?: (attempt: number) => void;
}

export interface ListQueueOptions {
  readonly startTimeOf?: (pid: number) => number | null;
}

export interface QueueWaiter {
  readonly path: string;
  readonly pid: number;
  readonly enqueuedAt: number;
  readonly name: string;
}

export interface QueueApiForTest {
  registerQueue(dir: string, options?: RegisterQueueOptions): QueueRecord;
  unregisterQueue(record: QueueRecord): void;
  listQueue(dir: string, options?: ListQueueOptions): QueueWaiter[];
  queueDir(name: string): string;
}

export const __queueForTest: QueueApiForTest;
