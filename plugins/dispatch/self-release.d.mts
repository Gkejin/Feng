import type { SelfReleaseView } from '@feng/contracts';

export const RUNNER: string;
export const RELEASE_TIMEOUT_MS: number;
export const STATE_FILE: string;
export const LOG_DIR: string;

/** 是不是 Feng 的源码：package.json 叫 feng，而且有出发布那条命令。 */
export function isFengSourceManifest(text: string): boolean;
/** 从出发布的记录里找卡在哪一步，用日常话说。 */
export function failedStepOf(log: string): string;
/** 记录文件名：出新版-年月日-时分秒.txt。 */
export function logFileName(now: number): string;

export interface SelfReleaseDeps {
  run(
    repoPath: string,
    logFile: string,
  ): Promise<{ readonly code: number | null; readonly timedOut: boolean }>;
  isFengSource(repoPath: string): Promise<boolean>;
  readRelease(repoPath: string): Promise<{ version: string; builtAt: string }>;
  readText(path: string): Promise<string>;
  readState(): Promise<string>;
  writeState(text: string): Promise<void>;
  logFile(now: number): string;
  emitNotice(kind: string, message: string, details?: readonly string[]): void;
  note(taskIds: readonly string[], text: string): void;
  changed(): void;
  now(): number;
}

export interface SelfRelease {
  restore(): Promise<void>;
  request(repoPath: string, taskId?: string): Promise<'started' | 'queued' | 'skipped'>;
  retry(): boolean;
  view(): SelfReleaseView | null;
  settled(): Promise<void>;
}

export function createSelfRelease(deps: SelfReleaseDeps): SelfRelease;
