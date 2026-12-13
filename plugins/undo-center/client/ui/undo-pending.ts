/**
 * 撤回发出后到有结果（改回了、没成、不批、超时）之前，那一条算「等待批准」，按钮灰掉，免得再发第二张审批卡。
 * 以工作副本状态为准：等批准期间撤回记录、恢复点条目带 pendingApprovalId（那张审批卡的编号），
 * 有就是在等，「去批准」也按它定位那张卡。刚点了确认、状态还没带上编号的那一小段由界面自己记着，
 * 这一类撤回回了结果就放开；撤回中心关了再开，界面记的清空，只看状态。
 */

export type UndoKind = 'write' | 'checkpoint';

/** 撤回记录或恢复点条目里跟等批准有关的那一段。 */
export interface PendingLike {
  readonly pendingApprovalId?: string;
}

function keyOf(kind: UndoKind, id: string): string {
  return `${kind}:${id}`;
}

/** 这条撤回正在等的那张审批卡的编号；没在等是空串。 */
export function pendingUndoApproval(item: PendingLike | undefined): string {
  return item?.pendingApprovalId?.trim() ?? '';
}

export function isAwaitingApproval(
  sent: ReadonlySet<string>,
  item: PendingLike | undefined,
  kind: UndoKind,
  id: string,
): boolean {
  return sent.has(keyOf(kind, id)) || pendingUndoApproval(item) !== '';
}

export function withSent(
  sent: ReadonlySet<string>,
  kind: UndoKind,
  id: string,
): ReadonlySet<string> {
  return new Set([...sent, keyOf(kind, id)]);
}

export function withoutSent(
  sent: ReadonlySet<string>,
  kind: UndoKind,
  id: string,
): ReadonlySet<string> {
  const key = keyOf(kind, id);
  return new Set([...sent].filter((entry) => entry !== key));
}

/** 这一类撤回回了结果：界面记的这一类全放开，还在等的由审批队列接着管。 */
export function releaseKind(sent: ReadonlySet<string>, kind: UndoKind): ReadonlySet<string> {
  return new Set([...sent].filter((entry) => !entry.startsWith(`${kind}:`)));
}

/** 工作副本状态里哪一步的结果算撤回有结果。 */
export function finishedKind(op: string): UndoKind | null {
  if (op === 'undoWrite') return 'write';
  if (op === 'undoCheckpoint') return 'checkpoint';
  return null;
}
