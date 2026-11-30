export const GUARD_CATEGORIES: readonly string[];

export interface GuardAction {
  command: string;
  paths: string[];
  workCopy: string;
  allowedPaths: string[];
}

export interface GuardDecision {
  blocked: boolean;
  category: string | null;
  rule: string;
}

export function normalizeAction(input: unknown): GuardAction;
export function evaluateAction(input: unknown, options?: { enabled?: boolean }): GuardDecision;
export function parseMemberUpdate(
  payload: unknown,
): (GuardAction & { memberId: string; sessionId: string; taskId: string }) | null;
export function buildHit(
  action: unknown,
  decision: GuardDecision,
  id: string,
): {
  id: string;
  taskId: string;
  category: string;
  command: string;
  paths: string[];
  rule: string;
  at: number;
};
