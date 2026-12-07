/**
 * 撤回发出后到有结果（改回了、没成、不批、超时）之前，那一条算「等待批准」，按钮灰掉，免得再发第二张审批卡。
 * 以审批队列为准：工作副本插件发的卡编号是「wt-undo-<记录编号>-…」「wt-checkpoint-<恢复点编号>-…」，
 * 队列里有这条还没定的卡就是在等。刚点了确认、卡还没进队列的那一小段由界面自己记着，
 * 这一类撤回回了结果就放开；撤回中心关了再开，界面记的清空，只看队列。
 */

export type UndoKind = 'write' | 'checkpoint';

const PREFIX: Readonly<Record<UndoKind, string>> = {
  write: 'wt-undo-',
  checkpoint: 'wt-checkpoint-',
};

interface CardLike {
  readonly approvalId: string;
  readonly status: string;
}

function keyOf(kind: UndoKind, id: string): string {
  return `${kind}:${id}`;
}

/** 这条撤回在审批队列里还没定的那张卡的编号；没有就是空串。 */
export function pendingUndoApproval(
  cards: readonly CardLike[],
  kind: UndoKind,
  id: string,
): string {
  const prefix = `${PREFIX[kind]}${id}-`;
  return (
    cards.find((card) => card.status === 'pending' && card.approvalId.startsWith(prefix))
      ?.approvalId ?? ''
  );
}

export function isAwaitingApproval(
  sent: ReadonlySet<string>,
  cards: readonly CardLike[],
  kind: UndoKind,
  id: string,
): boolean {
  return sent.has(keyOf(kind, id)) || pendingUndoApproval(cards, kind, id) !== '';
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
