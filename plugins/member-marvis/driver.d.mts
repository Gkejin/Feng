import type { MarvisDriver } from './fake-driver.mjs';
export declare const MARVIS_BADGE_TEXT: string;
export interface MarvisRealDriver extends MarvisDriver {
  readonly operations: readonly string[];
  waitDone(sessionId: string): Promise<boolean>;
  /** 删一个 Marvis 对话：正在跑的那条拒绝并写原因；经 Marvis 自己的 conversations.delete 删。 */
  deleteConversation(sessionId: string): Promise<{ ok: boolean; conversationId?: string }>;
  connect(options?: MarvisConnectOptions): Promise<unknown>;
  openWindow(
    options?: MarvisConnectOptions,
  ): Promise<{ action: 'already' | 'user-opened' | 'opened' }>;
}
/** 等调试端口开始时的中间提示。 */
export interface MarvisPortWaitNotice {
  message: string;
  totalMs: number;
  attempts: number;
}
export interface MarvisConnectOptions {
  onWaiting?: (notice: MarvisPortWaitNotice) => void;
}
export interface MarvisDriverOptions {
  fetch?: typeof fetch;
  WebSocket?: typeof WebSocket;
  launcher?: (args: readonly string[]) => unknown | Promise<unknown>;
  hasProcess?: () => boolean | Promise<boolean>;
  /** 拉起后等不到端口时记下进程号；下次启动先看它还在不在，在就只等端口、不重复拉起。 */
  isProcessAlive?: (pid: number) => boolean | Promise<boolean>;
  /** 驱动级的等端口提示；connect / openWindow 传了 onWaiting 时用传的那个。 */
  onPortWait?: (notice: MarvisPortWaitNotice) => void;
  waitMs?: number;
  waitAttempts?: number;
  pollMs?: number;
  pollAttempts?: number;
}
export declare function createMarvisDriver(options?: MarvisDriverOptions): MarvisRealDriver;
