import type { WorktreeCheckpointItem, WorktreeUndoItem } from '@feng/contracts';

/**
 * 撤回中心每一条写入记录的状态说明。
 * 普通写入一离开「可撤」状态 undoable 就是 false：先按状态说清是并回了、撤过了还是失效了，
 * 都不是才笼统写「不可撤回」。2026-11-30 查到先看 undoable 时，合并、撤过的条目全写成了「不可撤回」。
 * 动作一律叫「撤回」，跟插件名字定稿「撤回中心」一致；写入记录现在都是危险档，撤回要先过审批。
 */
export function undoStateLabel(item: WorktreeUndoItem, expired: boolean): string {
  if (item.kind === 'external') return '不可撤回';
  if (item.state === 'merged') return '已并回原项目 · 不能在这里撤回';
  if (item.state === 'undone') return '已撤回';
  if (item.state === 'stale') return item.reason || '已失效';
  if (item.undoable === false) return '不可撤回';
  if (expired) return '已过撤回期限';
  return '可撤回 · 需审批';
}

/** 检查点的状态说明：回到这个点会连同它之后的步骤一起撤回。 */
export function checkpointStateLabel(item: WorktreeCheckpointItem, expired: boolean): string {
  if (item.state === 'undone') return '已撤回';
  if (item.state === 'merged') return '已并回原项目 · 不能在这里撤回';
  if (item.state === 'stale') return item.reason || '已失效';
  if (expired) return '已过撤回期限';
  return '可回到这个点 · 需审批';
}
