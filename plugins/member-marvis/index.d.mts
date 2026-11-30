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
  autoConfirmEnabled(): boolean;
  dispose(): Promise<void>;
  limit(): number;
  label(memberId: string): string;
}
export interface MarvisServiceOptions {
  driver: MarvisDriver;
  emit?: (event: string, payload: Record<string, unknown>) => void;
  settings?: unknown;
  sleep?: (ms: number) => unknown | Promise<unknown>;
  pollMs?: number;
  pollAttempts?: number;
  autoConfirmMs?: number;
  maxAutoRetries?: number;
  maxConnectRetries?: number;
}
export declare function createMarvisService(options: MarvisServiceOptions): MarvisService;
export declare function marvisMemberDefinition(): Record<string, unknown>;
export declare function registerMarvisMember(registry: any): any;
export declare function buildApprovalCard(input: Record<string, unknown>): Record<string, unknown>;
