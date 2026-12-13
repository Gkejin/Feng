import type { GroupState, MessageRecord, SessionRecord } from './state.d.mts';

/** 时间线条目：在消息记录上多出轮次、是否还在长、改动时间和结构化细节。 */
export interface TimelineItem extends MessageRecord {
  round?: number;
  /** 这一轮还在长；同轮分片合并只看轮次，不看这个标记——重启读回的半截消息它一律是 false。 */
  streaming?: boolean;
  updatedAt?: number;
  detail?: Record<string, unknown>;
}

export function memberSessionKey(conversationId: string, memberId: string): string;
export function runningMembers(state: GroupState, sessionId: string): string[];
export function lastRound(state: GroupState, sessionId: string, memberId: string): number;
export function markRunning(
  state: GroupState,
  sessionId: string,
  memberIds: readonly string[],
): void;
export function applyMemberUpdate(
  state: GroupState,
  input?: unknown,
  now?: number,
): TimelineItem | null;
export function finishMemberTurn(
  state: GroupState,
  input?: unknown,
): { sessionId: string; items: TimelineItem[] };
export function recipientsFor(
  state: GroupState,
  input?: unknown,
): { memberIds: string[]; text: string; unresolved: string[] };
export function sendMessage(
  state: GroupState,
  input?: unknown,
  now?: number,
):
  | { session: SessionRecord; message: TimelineItem; memberIds: string[]; text: string }
  | { error: string }
  | null;
export function approvalItem(state: GroupState, approvalId: unknown): TimelineItem | null;
export function appendMemberError(state: GroupState, input?: unknown): TimelineItem;
