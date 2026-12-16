/**
 * 定时任务页收到的数据按外部数据收：派活状态里的 schedules 逐条、逐字段兜底，
 * 类型不对按空值，一条坏了只丢这一条，一次运行记录坏了只丢这一次，不让整页画不出来。
 * 运行记录在这里排好：新的在前。
 */
import {
  SCHEDULE_CATCH_UP_POLICIES,
  SCHEDULE_RUN_STATUSES,
  SCHEDULE_RUN_TRIGGERS,
  type ScheduleCatchUpPolicy,
  type ScheduleRunStatus,
  type ScheduleRunTrigger,
} from '@feng/contracts';

/** 一次运行：时刻都换成毫秒，读不出来的是 NaN（只有 finishedAt 可以是 null）。 */
export interface RunItem {
  readonly id: string;
  readonly sessionId: string;
  readonly trigger: ScheduleRunTrigger;
  readonly status: ScheduleRunStatus;
  readonly plannedAt: number;
  readonly startedAt: number;
  readonly finishedAt: number | null;
  /** 成员交回的正文；没交回是空串。 */
  readonly result: string;
  /** 没做成的原因；做完或还在跑是空串。 */
  readonly error: string;
}

/** 一条定时任务：名字没起是空串，界面退回用「做什么」那句。 */
export interface ScheduleItem {
  readonly id: string;
  readonly name: string;
  readonly text: string;
  readonly cron: string;
  readonly timezone: string;
  readonly memberId: string;
  readonly catchUp: ScheduleCatchUpPolicy;
  readonly paused: boolean;
  /** 老记账：上次派出去的计划时刻；读不出来是 NaN。没有运行记录的老条目靠它说「跑过」。 */
  readonly lastRun: number;
  readonly nextRun: number;
  /** 新的在前。 */
  readonly runs: readonly RunItem[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function str(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

function timeOf(value: unknown): number {
  return typeof value === 'string' && value !== '' ? Date.parse(value) : Number.NaN;
}

function oneOf<T extends string>(value: unknown, allowed: readonly T[]): T | null {
  return typeof value === 'string' && (allowed as readonly string[]).includes(value)
    ? (value as T)
    : null;
}

/** 排序用的时刻：开始时刻读不出来就用计划时刻，都读不出来排最后。 */
export function runTime(run: RunItem): number {
  const at = Number.isNaN(run.startedAt) ? run.plannedAt : run.startedAt;
  return Number.isNaN(at) ? Number.NEGATIVE_INFINITY : at;
}

/** 新的在前；同一时刻按编号倒序，排出来每次都一样。 */
export function sortRuns(runs: readonly RunItem[]): readonly RunItem[] {
  return [...runs].sort(
    (left, right) => runTime(right) - runTime(left) || right.id.localeCompare(left.id),
  );
}

export function readRun(raw: unknown): RunItem | null {
  if (!isRecord(raw)) return null;
  const id = str(raw['id']) || str(raw['taskId']);
  const trigger = oneOf(raw['trigger'], SCHEDULE_RUN_TRIGGERS);
  const status = oneOf(raw['status'], SCHEDULE_RUN_STATUSES);
  if (id === '' || trigger === null || status === null) return null;
  const finished = timeOf(raw['finishedAt']);
  return {
    id,
    sessionId: str(raw['sessionId']),
    trigger,
    status,
    plannedAt: timeOf(raw['plannedAt']),
    startedAt: timeOf(raw['startedAt']),
    finishedAt: Number.isNaN(finished) ? null : finished,
    result: str(raw['result']).trim(),
    error: str(raw['error']).trim(),
  };
}

export function readSchedule(raw: unknown): ScheduleItem | null {
  if (!isRecord(raw)) return null;
  const id = str(raw['id']);
  if (id === '') return null;
  const runs = Array.isArray(raw['runs'])
    ? raw['runs'].map(readRun).filter((run): run is RunItem => run !== null)
    : [];
  return {
    id,
    name: str(raw['name']).trim(),
    text: str(raw['text']),
    cron: str(raw['cron']),
    timezone: str(raw['timezone']),
    memberId: str(raw['memberId']),
    // 老存档没写补做选项按不补算，和后端调度表的默认一致。
    catchUp: oneOf(raw['catchUp'], SCHEDULE_CATCH_UP_POLICIES) ?? 'skip',
    paused: raw['paused'] === true,
    lastRun: timeOf(raw['lastRun']),
    nextRun: timeOf(raw['nextRun']),
    runs: sortRuns(runs),
  };
}

/** 整份清单：不是数组按空清单，认不出的条目丢掉。 */
export function readSchedules(raw: unknown): readonly ScheduleItem[] {
  if (!Array.isArray(raw)) return [];
  return raw.map(readSchedule).filter((item): item is ScheduleItem => item !== null);
}
