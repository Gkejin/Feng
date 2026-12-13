export declare const GENESIS_PREV_HASH: string;

export interface AuditRowHashInput {
  readonly prevHash: string;
  readonly id: number;
  readonly createdAt: number;
  readonly taskId: string;
  readonly approvalId: string;
  readonly kind: string;
  readonly actor: string;
  readonly payload: string;
}

export declare function auditRowHash(input: AuditRowHashInput): string;
