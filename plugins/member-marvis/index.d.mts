import type { MarvisDriver } from './fake-driver.mjs';
export declare const MARVIS_MEMBER_ID: 'marvis';
export declare const MARVIS_CONFIRM_APPROVAL_TYPE: 'marvis_confirm';
export declare const MARVIS_AUTO_CONFIRM_SETTING: 'autoConfirm.marvis';
export declare const MARVIS_DRIVER_OPERATIONS: readonly string[];
export interface MarvisService {
  readonly sessions: Map<string, Record<string, unknown>>;
  readonly approvals: Map<string, Record<string, unknown>>;
  handleAcpCommand(payload: Record<string, unknown>): Promise<Record<string, unknown>>;
  handleApprovalDecision(payload: Record<string, unknown>): Promise<Record<string, unknown>>;
  ensureConnected(): Promise<Record<string, unknown>>;
  runAutoConfirm(): Promise<void>;
  /** 看一眼你自己在 Marvis 里开的对话，有等确认的卡就点掉；测试直接调。 */
  watchOnce(): Promise<void>;
  /** 用风打开 Marvis，结果同时发成一条通知。 */
  openMarvis(): Promise<{ kind: 'marvis_opened' | 'marvis_problem'; message: string }>;
  autoConfirmEnabled(): boolean;
  /** 自动确认现在开着没有：有派给 Marvis 的活在跑才为 true，最后一件结束即 false。 */
  autoConfirmActive(): boolean;
  dispose(): Promise<void>;
  limit(): number;
  label(memberId: string): string;
}
export interface MarvisServiceOptions {
  driver: MarvisDriver;
  emit?: (event: string, payload: Record<string, unknown>) => void;
  settings?: unknown;
  sleep?: (ms: number) => unknown | Promise<unknown>;
  /** 注入时钟：判断没看到在跑的会话是否等够 60 秒；不给就用 Date.now。 */
  now?: () => number;
  pollMs?: number;
  pollAttempts?: number;
  autoConfirmMs?: number;
  maxAutoRetries?: number;
  maxConnectRetries?: number;
  /** 多久看一次你自己开的 Marvis 对话；只在有派给 Marvis 的活在跑时才看，0 或不给就不看。 */
  watchMs?: number;
}
export declare function createMarvisService(options: MarvisServiceOptions): MarvisService;
export declare function marvisMemberDefinition(): Record<string, unknown>;
export declare function registerMarvisMember(registry: any): any;
export declare function buildApprovalCard(input: Record<string, unknown>): Record<string, unknown>;
