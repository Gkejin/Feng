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

export interface TaskReports {
  readonly stats: {
    readonly byMember: readonly TaskReportRow[];
    readonly byType: readonly TaskReportRow[];
  };
  readonly handoff: string;
  readonly changes: string;
  readonly diary: TaskDiary;
}

export declare function buildDailyDiary(
  center: { readonly tasks?: readonly Record<string, unknown>[] },
  date?: Date,
): TaskDiary;

export declare function buildTaskReports(
  center: { readonly tasks?: readonly Record<string, unknown>[] },
  now?: number,
): TaskReports;
