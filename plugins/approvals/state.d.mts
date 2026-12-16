export const APPROVAL_CARD_FIELDS: readonly string[];
export const APPROVAL_ACTIONS: readonly string[];
export const APPROVAL_KEYS: Readonly<{
  approve: readonly string[];
  reject: readonly string[];
  edit: readonly string[];
  batch: readonly string[];
  safe: readonly string[];
}>;
export const HARD_DELETE_CATEGORIES: readonly string[];
export const EDIT_OPTIONS: readonly string[];

export interface ApprovalCardState {
  id: string;
  taskId: string;
  approvalId: string;
  source: string;
  category: string;
  status: string;
  command: string;
  paths: string[];
  workCopy: string;
  reversible: boolean;
  why: string;
  ifNot: string;
  alternative: string;
  sessionSkipAvailable: boolean;
  commandHash: string;
  createdAt: number;
  updatedAt: number;
  reason?: string;
  /** 谁定的这张卡：用户点的「你」、管家代批的「管家」、只读自动放行的「自动放行」；撤回、失效的卡不写。 */
  decidedBy?: string;
  merged?: number;
  mismatch?: { expected: string; actual: string };
  edit?: { option: string };
  memberId?: string;
  conversationId?: string;
  toolCallId?: string;
  title?: string;
  toolKind?: string;
  questionFields?: Record<string, unknown>[];
  /** 问答卡到点静默跳过的时刻。 */
  skipAt?: number;
}

export interface ApprovalState {
  sessionId: string;
  queue: ApprovalCardState[];
  plans: {
    id: string;
    taskId: string;
    goal: string;
    memberId: string;
    steps: string[];
    approved: boolean;
    revised: boolean;
    dropped?: boolean;
    at: number;
    held?: unknown[];
    approvedAt?: number;
    updatedAt?: number;
    reason?: string;
  }[];
  notices: {
    id: string;
    taskId: string;
    category: string;
    delayed: boolean;
    message: string;
    at: number;
  }[];
  decisions: {
    approvalId: string;
    allowed: boolean;
    reason?: string;
    command?: string;
    paths?: string[];
  }[];
  typing: boolean;
  readingDiff: boolean;
  lastView: { sessionId: string; cards: ApprovalCardState[] };
}

export function createApprovalState(sessionId?: string): ApprovalState;
export function validateCard(input: unknown): Record<string, unknown>;
export function buildCard(input: unknown): ApprovalCardState;
export function enqueueCard(
  state: ApprovalState,
  input: unknown,
): {
  card: ApprovalCardState;
  merged: boolean;
  /** 同一编号的卡还在待批：原样返回，服务端不重复记审计、不重复提醒。 */
  duplicate?: boolean;
  /** 同一编号的卡之前撤回或失效、又入队：重新打开成待批。 */
  reopened?: boolean;
};
export function isAutoApprovable(input: unknown): boolean;
export function autoApprove(state: ApprovalState, input: unknown): ApprovalCardState;
export const DECIDED_BY_USER: string;
export const DECIDED_BY_BUTLER: string;
export const DECIDED_BY_AUTO: string;
export function approveCard(
  state: ApprovalState,
  approvalId: string,
  reason?: string,
  approver?: string,
): ApprovalCardState | null;
export function rejectCard(
  state: ApprovalState,
  approvalId: string,
  reason?: string,
  approver?: string,
): ApprovalCardState | null;
export function withdrawCard(
  state: ApprovalState,
  approvalId: string,
  reason?: string,
): ApprovalCardState | null;
export function expireCard(
  state: ApprovalState,
  approvalId: string,
  reason?: string,
): ApprovalCardState | null;
export function editCard(
  state: ApprovalState,
  approvalId: string,
  patch: unknown,
): ApprovalCardState | null;
export function checkBeforeExecute(
  state: ApprovalState,
  approvalId: string,
  request: unknown,
): {
  allowed: boolean;
  reason: string;
  card: ApprovalCardState | null;
  expected?: string;
  actual?: string;
};
export function enqueuePlan(state: ApprovalState, input: unknown): ApprovalState['plans'][number];
export function holdPlanWrite(
  state: ApprovalState,
  planId: string,
  write: unknown,
): { held: boolean; plan: ApprovalState['plans'][number] | null };
export function approvePlan(
  state: ApprovalState,
  planId: string,
): ApprovalState['plans'][number] | null;
export function revisePlan(
  state: ApprovalState,
  planId: string,
  reason?: string,
): ApprovalState['plans'][number] | null;
export function dropPlan(
  state: ApprovalState,
  planId: string,
  reason?: string,
): ApprovalState['plans'][number] | null;
export function setInterrupt(
  state: ApprovalState,
  kind: string,
  value: boolean,
): { typing: boolean; readingDiff: boolean };
export function notify(state: ApprovalState, input: unknown): ApprovalState['notices'][number];
export function viewState(state: ApprovalState, sessionId?: string): Record<string, unknown>;
