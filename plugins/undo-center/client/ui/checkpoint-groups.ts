/**
 * 撤回中心「恢复点」一节的分组和几句字：按任务分组，组按组里最新一条的时间排、新的在前，组内也是新的在前；
 * 没挂在任务上的归一组。分组每次拿已经翻出来的整串重算，翻出来的老条目自然并进已有的组，组头不重复。
 * 规格见记忆仓库 项目/风/调研/界面参考/撤回中心/撤回中心.md 第 4 节③。
 */
import type { WorktreeCheckpointItem } from '@feng/contracts';

/** 没挂在任务上的那一组的组头。 */
export const NO_TASK_GROUP = '没挂在任务上的恢复点';

/** 这件任务在全部恢复点里最早那条的标签：回到它就是回到这件开工前。 */
export const FIRST_OF_TASK_TAG = '这件开始前';

type CheckpointLike = Pick<WorktreeCheckpointItem, 'id' | 'taskId' | 'createdAt'>;

export interface CheckpointGroup<T extends CheckpointLike> {
  /** 任务编号；没挂在任务上的是空串。 */
  readonly taskId: string;
  /** 这一组的恢复点，新的在前。 */
  readonly items: readonly T[];
}

function newestFirst(left: CheckpointLike, right: CheckpointLike): number {
  return right.createdAt - left.createdAt;
}

/** 按任务分组：组按组里最新一条排、新的在前；组内新的在前；时间一样的照原来的先后。 */
export function groupCheckpoints<T extends CheckpointLike>(
  items: readonly T[],
): readonly CheckpointGroup<T>[] {
  const byTask = new Map<string, T[]>();
  for (const item of items) {
    const list = byTask.get(item.taskId);
    if (list === undefined) byTask.set(item.taskId, [item]);
    else list.push(item);
  }
  return [...byTask.entries()]
    .map(([taskId, list]) => ({ taskId, items: [...list].sort(newestFirst) }))
    .sort((left, right) => {
      const a = left.items[0];
      const b = right.items[0];
      return a === undefined || b === undefined ? 0 : newestFirst(a, b);
    });
}

/** 组头写什么：读得到任务标题写标题，读不到写「任务 编号」（跟上面的任务筛选一样），没挂任务的写那一组的名字。 */
export function checkpointGroupTitle(taskId: string, title: string): string {
  if (taskId === '') return NO_TASK_GROUP;
  return title === '' ? `任务 ${taskId}` : title;
}

/** 组头右边那个数：这一组列出来的条数。 */
export function checkpointCountText(count: number): string {
  return `${count} 个恢复点`;
}

/** 这条要不要加「这件开始前」：服务端在全部恢复点里算的 firstOfTask，没挂任务的不标；不标是空串。 */
export function checkpointTag(
  item: Pick<WorktreeCheckpointItem, 'taskId' | 'firstOfTask'>,
): string {
  return item.firstOfTask === true && item.taskId !== '' ? FIRST_OF_TASK_TAG : '';
}

/** 列表底那行：总数比已翻出来的多就写「还有 N 个更早的恢复点」，全翻完是空串、不出这行。 */
export function moreCheckpointText(total: number, shown: number): string {
  const rest = total - shown;
  return rest > 0 ? `还有 ${rest} 个更早的恢复点` : '';
}
