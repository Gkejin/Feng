/** 节拍最长间隔：没有更近的到点时 60 秒看一眼。 */
export declare const SCHEDULE_TICK_MAX_MS: number;
/** 已到点却没派成（成员忙）时的重试间隔，回落到 30 秒节拍。 */
export declare const SCHEDULE_TICK_RETRY_MS: number;

export type SessionMode = 'new' | 'resume';
export type CatchUpPolicy = 'skip' | 'latest';

export interface ScheduleEntryInput {
  id?: string;
  /** 任务名字；空串、全空白按没起名存成 null。 */
  name?: string | null;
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
  /** 任务名字；老存档没有，按 null。 */
  name: string | null;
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

/** 改任务能改的字段；不给的字段不动。 */
export interface ScheduleEntryPatch {
  name?: string | null;
  text?: string;
  cron?: string;
  timezone?: string;
  memberId?: string;
  catchUp?: CatchUpPolicy;
  resultSessionId?: string | null;
  worktree?: string | null;
  sessionMode?: SessionMode;
  sessionId?: string | null;
}

export interface ScheduleEntryView extends ScheduleEntry {
  /** 下一次运行时间的 ISO 8601 字符串；暂停条目为 null。 */
  nextRun: string | null;
}

export interface MissedRunRecord {
  /** 条目快照；missedCatchUps 返回时锚点还没挪，missedOnStartup 返回时已挪到启动时刻之后。 */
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
  /** 改一条的错过补跑档位；只认 skip、latest，其他档位抛错。 */
  setCatchUp(id: string, catchUp: CatchUpPolicy): ScheduleEntryView;
  /**
   * 改一条已有的任务，id、建的时刻、上次真跑过的时刻和暂停状态不变；
   * 改了 cron 或时区时锚点挪到 at，下一次从 at 往后按新时间算。不合法的改动整条拒绝。
   */
  update(id: string, patch: ScheduleEntryPatch, at?: Date | string): ScheduleEntryView;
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
  /**
   * 算未暂停条目里 latest 该补的最近一次错过；只算不改锚点。
   * 派活被拒时调用方留原锚点，等成员空了重派同一个 taskId。
   */
  missedCatchUps(now: Date | string): MissedRunRecord[];
  /** 算错过、把未暂停条目的锚点挪到 now，返回补跑记录（快照按挪过锚点之后算）。 */
  missedOnStartup(now: Date | string): MissedRunRecord[];
  /** 把一条的补跑锚点挪到 at：只在这条派成之后调。 */
  advanceAnchor(id: string, at: Date | string): ScheduleEntryView;
  /** 把未暂停条目的锚点统一挪到 now；keepIds 里的不动（被拒的错过留着等重派）。 */
  advanceAnchors(now: Date | string, keepIds?: Iterable<string> | null): ScheduleEntryView[];
  markRun(id: string, at: Date | string): ScheduleEntryView;
  toJSON(): ScheduleEntry[];
  readonly skipped: readonly SkippedScheduleEntry[];
}

export declare function createScheduleTable(options?: CreateScheduleTableOptions): ScheduleTable;
