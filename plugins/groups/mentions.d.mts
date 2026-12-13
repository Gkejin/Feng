export interface GroupRosterMember {
  id: string;
  name: string;
  status: string;
  worktreeId: string;
  readonly [key: string]: unknown;
}

export interface MentionResult {
  readonly memberIds: string[];
  readonly text: string;
  readonly unresolved: string[];
}

export function normalizeMemberStatus(value: unknown): string;
export function normalizeGroupMembers(value: unknown): GroupRosterMember[];
export function resolveMentions(text: unknown, members: unknown): MentionResult;
