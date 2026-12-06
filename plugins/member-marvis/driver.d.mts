import type { MarvisDriver } from './fake-driver.mjs';
export declare const MARVIS_BADGE_TEXT: string;
export interface MarvisRealDriver extends MarvisDriver {
  readonly operations: readonly string[];
  waitDone(sessionId: string): Promise<boolean>;
  openWindow(): Promise<{ action: 'already' | 'user-opened' | 'opened' }>;
}
export interface MarvisDriverOptions {
  fetch?: typeof fetch;
  WebSocket?: typeof WebSocket;
  launcher?: (args: readonly string[]) => unknown | Promise<unknown>;
  hasProcess?: () => boolean | Promise<boolean>;
  /** 拉起后等不到端口时记下进程号；下次启动先看它还在不在，在就只等端口、不重复拉起。 */
  isProcessAlive?: (pid: number) => boolean | Promise<boolean>;
  waitMs?: number;
  waitAttempts?: number;
  pollMs?: number;
  pollAttempts?: number;
}
export declare function createMarvisDriver(options?: MarvisDriverOptions): MarvisRealDriver;
