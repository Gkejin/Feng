import type { ChatMode, GoalStatus } from '@feng/contracts';
import type { GroupState, SessionRecord } from './state.d.mts';

export const PLAN_STEP_LIMIT: number;
export function sessionModeOf(session: SessionRecord | null | undefined): ChatMode;
export function planLockedOf(session: Partial<SessionRecord> | null | undefined): boolean;
export function setSessionMode(
  state: GroupState,
  sessionId: string,
  input: { mode?: unknown; objective?: unknown; maxRounds?: unknown } | null | undefined,
  settingValues: Record<string, unknown> | null | undefined,
): SessionRecord | null;
export function promptTextFor(
  session: SessionRecord,
  text: string,
  settingValues: Record<string, unknown> | null | undefined,
): string;
export function planStepsFromText(text: string): string[];
export type RoundEndStep =
  | { kind: 'plan'; steps: string[]; reply: string }
  | { kind: 'continue'; prompt: string; rounds: number }
  | { kind: 'stop'; status: Exclude<GoalStatus, 'running'>; text: string };
export function roundEnd(
  state: GroupState,
  session: SessionRecord,
  memberId: string,
): RoundEndStep | null;
export function stopGoal(session: SessionRecord | null | undefined): string | null;
export function failGoal(session: SessionRecord | null | undefined): string | null;
export function modeEntries(state: GroupState): [string, Record<string, unknown>][];
export function restoreMode(session: SessionRecord | null | undefined, payload: unknown): void;
