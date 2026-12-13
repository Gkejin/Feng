export interface WorktreeUndoEntryLike {
  readonly id: string;
  readonly worktreeId: string;
  readonly taskId: string;
  readonly memberId: string;
  readonly path: string;
  readonly relativePath: string;
  readonly conversationId?: string;
  readonly kind: 'create' | 'overwrite' | 'delete' | 'external';
  readonly risk: 'danger';
  readonly state: 'available' | 'merged' | 'undone' | 'stale';
  readonly reason: string;
  readonly beforeText: string | null;
  readonly afterText: string;
  readonly beforeHash: string | null;
  readonly afterHash: string;
  readonly createdAt: number;
  readonly deadline: number;
  readonly undoneAt: number | null;
}

export const UNDO_WINDOW_MS: number;
export const MAX_UNDO_SNAPSHOT_BYTES: number;
export const CHECKPOINT_RECORD_MARKER: string;
export const NON_UNDOABLE_RECORD_MARKER: string;

export function sha256(text: string): string;
export function isTextSnapshotSafe(text: string): boolean;
export function snapshotTooLarge(text: string | null): boolean;
export const MAX_DIFF_BYTES: number;
export function isBinaryText(text: string): boolean;
export function lineDiffCounts(
  beforeText: string | null,
  afterText: string | null,
): { readonly added: number; readonly removed: number } | null;
export function undoLineCounts(entry: {
  readonly kind: string;
  readonly beforeText: string | null;
  readonly afterText: string;
}): { readonly added: number; readonly removed: number } | null;
export function classifyWrite(beforeText: string | null): {
  readonly kind: 'create' | 'overwrite';
  readonly risk: 'danger';
};
export function undoLabel(entry: { readonly kind: string; readonly relativePath: string }): string;
export function undoImpact(entry: { readonly kind: string }): string;
export interface CanUndoEntryLike {
  readonly state: string;
  readonly reason: string;
  readonly deadline: number;
  readonly path: string;
  /** 新建文件的收回对应「文件不在」，要用 kind 和 beforeHash 认出已经撤回过。 */
  readonly kind?: string;
  readonly beforeHash?: string | null;
  readonly afterHash: string;
  readonly worktreeId?: string;
}

export function canUndoWrite(options: {
  readonly entry: CanUndoEntryLike;
  readonly row: { readonly worktreePath: string; readonly status: string };
  readonly currentText: string | null;
  readonly now?: number;
}): { readonly ok: boolean; readonly reason: string; readonly needsRelabel?: boolean };
export function buildUndoApprovalCard(
  entry: WorktreeUndoEntryLike,
  row: { readonly worktreePath: string },
  approvalId: string,
): Record<string, unknown>;
export function toUndoItem(entry: WorktreeUndoEntryLike): Record<string, unknown>;
export function isCheckpointRecord(entry: WorktreeUndoEntryLike): boolean;
export function isNonUndoableRecord(entry: WorktreeUndoEntryLike): boolean;
export function toCheckpointItem(entry: WorktreeUndoEntryLike): Record<string, unknown> | null;
export function buildCheckpointApprovalCard(
  checkpoint: Record<string, unknown>,
  row: { readonly worktreePath: string },
  approvalId: string,
  paths: readonly string[],
): Record<string, unknown>;
