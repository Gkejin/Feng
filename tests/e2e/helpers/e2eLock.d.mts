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
