import type { WorktreeCheckpointItem, WorktreeUndoItem } from '@feng/contracts';

/**
 * 撤回中心每一条写入记录的状态说明。
 * 普通写入一离开「可撤」状态 undoable 就是 false：先按状态说清是合并了、撤过了还是失效了，
 * 都不是才笼统写「不可撤回」。2026-11-30 查到先看 undoable 时，合并、撤过的条目全写成了「不可撤回」。
 */
export function undoStateLabel(item: WorktreeUndoItem, expired: boolean): string {
  if (item.kind === 'external') return '不可撤回';
  if (item.state === 'merged') return '已并入主线 · 不从这里回滚';
  if (item.state === 'undone') return '已撤销';
  if (item.state === 'stale') return item.reason || '已失效';
  if (item.undoable === false) return '不可撤回';
  if (expired) return '已过撤销窗口';
  return '可撤销 · 需审批确认';
}

/** 检查点的状态说明：回到这个点会连同它之后的步骤一起撤。 */
export function checkpointStateLabel(item: WorktreeCheckpointItem, expired: boolean): string {
  if (item.state === 'undone') return '已撤销';
  if (item.state === 'merged') return '已并入主线 · 不从这里回滚';
  if (item.state === 'stale') return item.reason || '已失效';
  if (expired) return '已过撤销窗口';
  return '可回到这个点 · 需审批确认';
}
