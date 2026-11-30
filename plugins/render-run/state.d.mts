export type MemberUpdateKind =
  'message' | 'thought' | 'tool_call' | 'plan' | 'config' | 'usage' | 'compaction';

export const UPDATE_KINDS: readonly MemberUpdateKind[];
export const DETERMINACY_LEVELS: readonly Determinacy[];
export const RESTORE_MODES: readonly RestoreMode[];

/** 空串是还没有结果：成员一轮做完才给档位。 */
export type Determinacy = 'certain' | 'likely' | 'uncertain' | '';

export type RestoreMode = 'code' | 'conversation' | 'both';

export interface ExtractedCitation {
  readonly blockId: string;
  readonly from: number | null;
  readonly to: number | null;
  readonly start: number;
  readonly end: number;
  readonly marker: string;
  readonly version?: number | string;
  readonly title?: string;
  readonly scope?: string;
  readonly groupId?: string;
  readonly memberId?: string;
}

export interface CitationExtractionOptions {
  readonly resolve?: (blockId: string) => Record<string, unknown> | null;
}

export function extractCitations(
  text: string,
  options?: CitationExtractionOptions,
): readonly ExtractedCitation[];

export interface RunBar {
  readonly kind: MemberUpdateKind;
  readonly title: string;
  readonly body: string;
  readonly raw: string;
  readonly citations: readonly ExtractedCitation[];
  readonly collapsed: boolean;
  readonly tool?: string;
  readonly status?: string;
  readonly steps?: readonly unknown[];
  readonly used?: number;
  readonly size?: number;
  readonly compactionId?: string;
}

export interface RunStep {
  id: string;
  status: string;
  params: Record<string, unknown>;
  resends: readonly { readonly from: string; readonly to: string }[];
  runs: number;
}

export interface RunState {
  bars: RunBar[];
  steps: RunStep[];
  restoreMenu: {
    checkpointId: string;
    mode: RestoreMode;
    label: string;
    round: number;
  }[];
  determinacy: Determinacy;
  summary: string;
}

export function createRunState(): RunState;
export function projectUpdate(
  state: RunState,
  update: Record<string, unknown> | null,
  options?: CitationExtractionOptions,
): RunBar;
export function groupedBars(state: RunState): Record<MemberUpdateKind, readonly RunBar[]>;
export function buildRestoreMenu(
  checkpoints: readonly (Record<string, unknown> | null)[],
): RunState['restoreMenu'];
export function setDeterminacy(
  state: RunState,
  level: Determinacy | string,
  summary: string,
): { determinacy: Determinacy; summary: string };
export function clearDeterminacy(state: RunState): { determinacy: ''; summary: '' };

export function editResend(state: RunState, stepId: string, newText: string): RunStep | null;

export function recordStep(state: RunState, step: Record<string, unknown> | null): RunStep;
export function rerunStep(
  state: RunState,
  stepId: string,
  patch: Record<string, unknown> | null,
  executor?: (payload: { stepId: string; params: Record<string, unknown> }) => void,
): number;
