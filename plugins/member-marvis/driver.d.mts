import type { MarvisDriver } from './fake-driver.mjs';
export declare const MARVIS_BADGE_TEXT: string;
export interface MarvisRealDriver extends MarvisDriver {
  readonly operations: readonly string[];
  waitDone(sessionId: string): Promise<boolean>;
}
export interface MarvisDriverOptions {
  fetch?: typeof fetch;
  WebSocket?: typeof WebSocket;
  launcher?: (args: readonly string[]) => unknown | Promise<unknown>;
  hasProcess?: () => boolean | Promise<boolean>;
  waitMs?: number;
  waitAttempts?: number;
  pollMs?: number;
  pollAttempts?: number;
}
export declare function createMarvisDriver(options?: MarvisDriverOptions): MarvisRealDriver;
