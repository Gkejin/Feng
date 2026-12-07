/**
 * 群聊状态条里哪些件刚变成「已交回」：时间线没停在底部时，只这一个节点出「有新内容」胶囊。
 * 跟上一次看到的比：上次在这段对话里见过、那时还不是已交回、这次是了，才算。
 * 切对话后第一次拿到的、刚出现就已交回的都不算，免得一打开对话就冒胶囊。
 */

interface StatusLike {
  readonly id: string;
  readonly status: string;
}

export interface StatusSnapshot {
  readonly session: string;
  readonly statuses: ReadonlyMap<string, string>;
}

const DELIVERED = 'submitted';

export function snapshotOf(session: string, tasks: readonly StatusLike[]): StatusSnapshot {
  return { session, statuses: new Map(tasks.map((task) => [task.id, task.status])) };
}

export function newlyDelivered(
  before: StatusSnapshot | null,
  session: string,
  tasks: readonly StatusLike[],
): string[] {
  if (before?.session !== session) return [];
  return tasks
    .filter((task) => {
      const was = before.statuses.get(task.id);
      return task.status === DELIVERED && was !== undefined && was !== DELIVERED;
    })
    .map((task) => task.id);
}
