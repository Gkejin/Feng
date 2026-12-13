/** 和存储包的 APPROVALS_STORE_SERVICE 同值。 */
export declare const APPROVALS_STORE_SERVICE: 'approvals:store';
/** 重启时还没定的卡和计划写进卡上的原因。 */
export declare const RESTART_REASON: string;

/** 计划还在等你点头：没批、没退回、也没失效。 */
export function planIsOpen(plan: Readonly<Record<string, unknown>>): boolean;

export interface ApprovalSessionLike {
  readonly sessionId: string;
  readonly queue: Record<string, unknown>[];
  readonly plans: Record<string, unknown>[];
}

export interface ApprovalsPersistence {
  /** 读回卡和计划放进各自会话，还没定的标成已失效；返回放了东西的会话。 */
  restore<S extends ApprovalSessionLike>(sessionFor: (payload: { sessionId: string }) => S): S[];
  /** 变了的卡和计划写进去。 */
  save(session: ApprovalSessionLike): void;
}

export function createApprovalsPersistence(
  store: unknown,
  now?: () => number,
): ApprovalsPersistence;
