/** 节拍最长间隔：没有更近的到点时 60 秒看一眼。 */
export declare const SCHEDULE_TICK_MAX_MS: number;
/** 已到点却没派成（成员忙）时的重试间隔，回落到 30 秒节拍。 */
export declare const SCHEDULE_TICK_RETRY_MS: number;

export type SessionMode = 'new' | 'resume';
export type CatchUpPolicy = 'skip' | 'latest';

export interface ScheduleEntryInput {
  id?: string;
  cron: string;
  timezone: string;
  text: string;
  memberId: string;
  sessionMode: SessionMode;
  sessionId?: string | null;
  /** 结果回送到的目标会话 id；不填或 null 表示不回送。 */
  resultSessionId?: string | null;
  worktree?: string | null;
  catchUp?: CatchUpPolicy;
  paused?: boolean;
  lastRun?: string | null;
  createdAt?: string;
  resumedAt?: string | null;
  anchorAt?: string | null;
}

export interface ScheduleEntry {
  id: string;
  cron: string;
  timezone: string;
  text: string;
  memberId: string;
  sessionMode: SessionMode;
  sessionId: string | null;
  /** 结果回送到的目标会话 id；老存档缺省时为 null。 */
  resultSessionId?: string | null;
  worktree: string | null;
  catchUp: CatchUpPolicy;
  paused: boolean;
  lastRun: string | null;
  createdAt: string;
  resumedAt: string | null;
  anchorAt: string | null;
}

export interface ScheduleEntryView extends ScheduleEntry {
  /** 下一次运行时间的 ISO 8601 字符串；暂停条目为 null。 */
  nextRun: string | null;
}

export interface MissedRunRecord {
  /** 已经把下一次计算用的锚点挪到启动时刻之后的条目快照。 */
  entry: ScheduleEntryView;
  /** 补跑对应的错过时刻，ISO 8601 字符串。 */
  missedAt: string;
}

export interface SkippedScheduleEntry {
  id: string;
  reason: string;
}

export interface CreateScheduleTableOptions {
  /** 固定时刻或返回时刻的函数；仅用于生成 createdAt，调度计算不读真实时钟。 */
  now?: Date | (() => Date);
  /** toJSON() 的存档数据；不合法条目逐条跳过，不阻断建表。 */
  initial?: readonly unknown[];
}

export interface ScheduleTable {
  add(entry: ScheduleEntryInput, at?: Date | string): ScheduleEntryView;
  pause(id: string): ScheduleEntryView;
  resume(id: string, at?: Date | string): ScheduleEntryView;
  remove(id: string): boolean;
  list(): ScheduleEntryView[];
  /**
   * 到点该派的条目。按条目的 catchUp 算错过：只有一次到点没派成时照常重试；
   * 睡过/关机错过的（两次以上已过去）不在节拍里派——skip 挪锚点跳过，
   * latest 留着锚点交给 schedule-catch-up 补最近一次。
   *
   * attemptedAt 记节拍试派过哪一次（条目 id → 计划时刻的毫秒数），只在内存里，
   * 进程重启即清空。skip 条目只差一次到点，但迟到超过一个节拍窗口
   * （SCHEDULE_TICK_MAX_MS + SCHEDULE_TICK_RETRY_MS），且这一次没被节拍试派过，
   * 也算睡过错过：锚点挪到 now、不进返回值；试派过的（成员忙、没回确认）照旧留在返回值里重试。
   */
  due(now: Date | string, attemptedAt?: ReadonlyMap<string, number>): ScheduleEntryView[];
  missedOnStartup(now: Date | string): MissedRunRecord[];
  markRun(id: string, at: Date | string): ScheduleEntryView;
  toJSON(): ScheduleEntry[];
  readonly skipped: readonly SkippedScheduleEntry[];
}

export declare function createScheduleTable(options?: CreateScheduleTableOptions): ScheduleTable;
