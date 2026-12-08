export type MemberUpdateKind =
  'message' | 'thought' | 'tool_call' | 'plan' | 'config' | 'usage' | 'compaction';
/** 收起说明条不是 ACP 事件，单独一类，不进七类汇总。 */
export type RunBarKind = MemberUpdateKind | 'notice';

export const UPDATE_KINDS: readonly MemberUpdateKind[];
/** 单会话执行条上限，超出的最旧条收起。 */
export const BAR_LIMIT: number;
/** 把执行条数组裁到上限内，最前留一条收起说明。 */
export function capBars(bars: readonly RunBar[]): RunBar[];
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
  readonly kind: RunBarKind;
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
  /** 压缩条的身份之一：同轮不同 compactionId 各记一条。 */
  readonly compactionId?: string;
  /** 同一帧重发按 kind + 这三样认成一条；压缩再按 compactionId 区分；旧事件没带就留空。 */
  readonly memberId?: string;
  readonly round?: number | null;
  readonly toolCallId?: string;
  /** body/raw 超长被截断：中间行已收起。 */
  readonly truncated?: boolean;
  /** 收起说明条专用：更早的这么多条已收起。 */
  readonly collapsedCount?: number;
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
