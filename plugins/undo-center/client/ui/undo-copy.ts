import type { WorktreeCheckpointItem, WorktreeUndoItem } from '@feng/contracts';

/** 撤回发出后、还没批准或回结果时，那一行写的状态。 */
export const UNDO_AWAITING = '等待批准';

/** 单条撤回发出后提示条的说法。 */
export const UNDO_SENT_NOTICE = '撤回已发出，批准后才会改回文件';

/** 回到恢复点发出后提示条的说法。 */
export const CHECKPOINT_SENT_NOTICE = '已发出，批准后才会回到这个恢复点';

/** 记录还标着可撤、工作副本却已收起（并回、丢弃、找不到）时的说法：没有「撤回…」按钮，不能再写「可撤回」。 */
export const WORKTREE_GONE = '工作副本已不在用 · 不能在这里撤回';

/**
 * 撤回中心每一条写入记录的状态说明。
 * 普通写入一离开「可撤」状态 undoable 就是 false：先按状态说清是并回了、撤过了还是失效了，
 * 都不是才笼统写「不可撤回」。2026-11-30 查到先看 undoable 时，合并、撤过的条目全写成了「不可撤回」。
 * 动作一律叫「撤回」，跟插件名字定稿「撤回中心」一致；写入记录现在都是危险档，撤回要先过审批。
 */
export function undoStateLabel(
  item: WorktreeUndoItem,
  expired: boolean,
  worktreeActive = true,
): string {
  if (item.kind === 'external') return '不可撤回';
  if (item.state === 'merged') return '已并回原项目 · 不能在这里撤回';
  if (item.state === 'undone') return '已撤回';
  if (item.state === 'stale') return item.reason || '已失效';
  if (item.undoable === false) return '不可撤回';
  if (!worktreeActive) return WORKTREE_GONE;
  if (expired) return '已过撤回期限';
  return '可撤回 · 需审批';
}

/** 检查点的状态说明：回到这个点会连同它之后的步骤一起撤回。 */
export function checkpointStateLabel(
  item: WorktreeCheckpointItem,
  expired: boolean,
  worktreeActive = true,
): string {
  if (item.state === 'undone') return '已撤回';
  if (item.state === 'merged') return '已并回原项目 · 不能在这里撤回';
  if (item.state === 'stale') return item.reason || '已失效';
  if (!worktreeActive) return WORKTREE_GONE;
  if (expired) return '已过撤回期限';
  return '可回到这个点 · 需审批';
}

/** 等待批准那一行和「已发出」提示条上的按钮：直达那张审批卡。 */
export const GO_APPROVE = '去批准';

/** 点「去批准」时任务中心没装或没开着。 */
export const GO_APPROVE_FAILED =
  '没能打开审批卡：任务中心插件关着。到设置「插件」里打开它后再试，或在顶栏「待批准」里找这张卡';
