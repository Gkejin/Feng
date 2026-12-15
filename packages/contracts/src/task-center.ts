/** 任务中心：存档服务契约。任务和事件的结构由任务清单插件的状态机定，存档只管原样存取。 */

export const TASK_CENTER_STORE_SERVICE = 'task-center:store';

/**
 * 排队的件还没人点名派时的说法：任务中心不自动派，成员只在主助手点名派或用户点「派出」时开工。
 * 任务中心后端、界面、派活 MCP 的摘要都用这一句，只在这里定义。
 */
export const TASK_CENTER_AWAIT_DISPATCH = '等主助手或你派';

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

/** 按件重读：只回 rev 变了的行和这一轮完整的每件行版本。 */
export interface TaskCenterIncrementalLoaded {
  /** 编号集合没变时和全量 load 的 meta 同形状；新增或删件时可能被整份重读取代。 */
  readonly meta: unknown;
  /** 只含 rev 变了、内容读得出来的任务行。 */
  readonly tasks: readonly unknown[];
  /** 读不出来的那几件的编号。 */
  readonly skipped: readonly string[];
  /** 这一轮每件读得出来的行的 rev，键是编号。 */
  readonly taskRevs: Readonly<Record<string, number>>;
  /** 编号集合和这份表不一致（有增有删）：调用方要整份重读。 */
  readonly idsChanged: boolean;
  readonly metaRev?: number;
  readonly metaBroken?: boolean;
}

export interface TaskCenterStore {
  load(): TaskCenterLoaded;
  /** 按件读：给上一轮的 taskRevs，只回 rev 变了的几件和新的 taskRevs。
   *  新增或删件时 idsChanged=true，调用方按整份 load 处理。 */
  loadSince(revs: Readonly<Record<string, number>>): TaskCenterIncrementalLoaded;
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
