/** M19 调度存档服务：宿主侧用数据库保存派活插件的调度表。 */
export const SCHEDULES_STORE_SERVICE = 'dispatch:schedules-store';

/** 与调度表 toJSON() 一一对应的存档记录；所有时间列都是 ISO 字符串。 */
export interface ScheduleRecord {
  readonly id: string;
  readonly cron: string;
  readonly timezone: string;
  readonly text: string;
  readonly memberId: string;
  readonly sessionMode: string;
  readonly sessionId: string | null;
  /** 结果回送到的目标会话 id；老存档没有该字段，读取时按 null 处理。 */
  readonly resultSessionId?: string | null;
  readonly worktree: string | null;
  readonly catchUp: 'skip' | 'latest';
  readonly paused: boolean;
  readonly createdAt: string;
  readonly lastRun: string | null;
  readonly resumedAt: string | null;
  readonly anchorAt: string | null;
}

/** 调度存档的宿主服务；upsert 是 put 的同义别名，方便插件按名字调用。 */
export interface SchedulesStore {
  readonly list: () => readonly ScheduleRecord[];
  readonly put: (record: ScheduleRecord) => void;
  readonly upsert: (record: ScheduleRecord) => void;
  readonly remove: (id: string) => boolean;
}
