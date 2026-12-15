import type { SessionModelFields, SessionSearchHit } from '@feng/contracts';
import type { GroupRecord, GroupState, SessionRecord } from './state.d.mts';

export const MAIN_SESSION_GROUP_NAME: string;
export function migrateSessionModel(
  state: GroupState,
  options?: { moveTrash?: boolean },
): SessionRecord[];
export function renameLegacyGroups(state: GroupState): GroupRecord[];
export function defaultSessionMember(
  settingValues: Record<string, unknown> | null | undefined,
): string;
export function newSession(
  state: GroupState,
  input: { id?: string; memberId?: string; title?: string } | null | undefined,
  settingValues: Record<string, unknown> | null | undefined,
): SessionRecord;
export function markDispatched(
  state: GroupState,
  session: SessionRecord | null | undefined,
  input: { mainSessionId?: unknown; dispatchedBy?: unknown; memberId?: unknown } | null | undefined,
): void;
export function addSessionMembers(
  session: SessionRecord | null | undefined,
  memberIds: readonly string[] | null | undefined,
): void;
export function needsModelTitle(session: SessionRecord | null | undefined): boolean;
export function firstExchange(
  state: GroupState,
  sessionId: string,
): { userText: string; replyText: string } | null;
export function applyModelTitle(session: SessionRecord | null | undefined, raw: unknown): boolean;
export function searchMessages(
  state: GroupState,
  keyword: string,
  limit?: number,
): SessionSearchHit[];
export function sessionModelEntries(state: GroupState): [string, Partial<SessionModelFields>][];
export function restoreSessionModel(
  session: SessionRecord | null | undefined,
  payload: unknown,
): void;
