export interface TaskReportRow {
  readonly name: string;
  readonly tasks: number;
  readonly accepted: number;
  readonly activeMs: number;
  readonly input: number;
  readonly cost: number;
  readonly tokenReported: boolean;
  readonly costReported: boolean;
  readonly currency: string;
  readonly duration: string;
}

export interface TaskDiary {
  readonly date: string;
  readonly filename: string;
  readonly text: string;
}

export interface TaskReportStats {
  readonly byMember: readonly TaskReportRow[];
  readonly byType: readonly TaskReportRow[];
}

/** 按需取全文的种类：全部任务汇总 / 完工改动清单 / 日报。 */
export type TaskReportKind = 'handoff' | 'changes' | 'diary';

export interface TaskReports {
  readonly stats: TaskReportStats;
  readonly handoff: string;
  readonly changes: string;
  readonly diary: TaskDiary;
}

export declare function buildReportStats(
  center: { readonly tasks?: readonly Record<string, unknown>[] },
  now?: number,
): TaskReportStats;

/** 统计按库版本缓存：同一版本只算一次，版本变了或给不出版本（-1）就重算。 */
export interface TaskReportStatsCache {
  get(
    center: { readonly tasks?: readonly Record<string, unknown>[] },
    revision: number,
    now?: number,
  ): TaskReportStats;
  clear(): void;
}

export declare function createReportStatsCache(): TaskReportStatsCache;

export declare function buildDailyDiary(
  center: { readonly tasks?: readonly Record<string, unknown>[] },
  date?: Date,
): TaskDiary;

export declare function buildTaskReports(
  center: { readonly tasks?: readonly Record<string, unknown>[] },
  now?: number,
): TaskReports;
