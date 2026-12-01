/** 任务中心：存档服务契约。任务和事件的结构由任务清单插件的状态机定，存档只管原样存取。 */

export const TASK_CENTER_STORE_SERVICE = 'task-center:store';

export interface TaskCenterEventRecord {
  readonly seq?: number;
  readonly taskId: string;
  readonly at: number;
  readonly actor: string;
  readonly kind: string;
  readonly text: string;
}

export interface TaskCenterLoaded {
  /** 序号、暂停、主脑最后露面的时间；没存过或读不出来时为 null。 */
  readonly meta: unknown;
  readonly tasks: readonly unknown[];
  /** 读不出来的那几件的编号：原样留在存档里不动，新任务也不用这些编号。 */
  readonly skipped: readonly string[];
  /** 序号、暂停那一行在、但读不出来。 */
  readonly metaBroken?: boolean;
}

export interface TaskCenterStore {
  load(): TaskCenterLoaded;
  /** 一批任务整份写回（按编号覆盖），和 meta、这次的事件一起在一个事务里写，不会只写一半。 */
  save(
    tasks: readonly { readonly id: string; readonly updatedAt: number }[],
    meta: unknown,
    events?: readonly TaskCenterEventRecord[],
  ): void;
  appendEvents(events: readonly TaskCenterEventRecord[]): void;
  /** 最近的事件，按发生先后排；给了任务编号只看这一件的。 */
  recentEvents(limit: number, taskId?: string): TaskCenterEventRecord[];
}
