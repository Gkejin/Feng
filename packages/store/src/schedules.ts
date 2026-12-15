import type { DatabaseSync } from 'node:sqlite';
import {
  SCHEDULE_CATCH_UP_POLICIES,
  SCHEDULE_RUN_STATUSES,
  SCHEDULE_RUN_TRIGGERS,
  SCHEDULES_STORE_SERVICE,
  type ScheduleCatchUpPolicy,
  type ScheduleRecord,
  type ScheduleRunRecord,
  type ScheduleRunStatus,
  type ScheduleRunTrigger,
  type SchedulesStore,
} from '@feng/contracts';
import type { Store } from './db.js';

export { SCHEDULES_STORE_SERVICE };
export type { ScheduleRecord, ScheduleRunRecord, SchedulesStore };

interface ScheduleRow {
  readonly id: string;
  readonly name?: string | null;
  readonly cron: string;
  readonly timezone: string;
  readonly text: string;
  readonly member_id: string;
  readonly session_mode: string;
  readonly session_id: string | null;
  readonly result_session_id?: string | null;
  readonly worktree: string | null;
  readonly catch_up: string;
  readonly paused: number;
  readonly created_at: string;
  readonly last_run: string | null;
  readonly resumed_at: string | null;
  readonly anchor_at: string | null;
}

interface RunRow {
  readonly id: string;
  readonly schedule_id: string;
  readonly task_id: string;
  readonly session_id: string;
  readonly trigger: string;
  readonly planned_at: string;
  readonly started_at: string;
  readonly status: string;
  readonly finished_at: string | null;
  readonly result: string | null;
  readonly error: string | null;
}

function isCatchUp(value: string): value is ScheduleCatchUpPolicy {
  return (SCHEDULE_CATCH_UP_POLICIES as readonly string[]).includes(value);
}

function toRecord(row: ScheduleRow): ScheduleRecord {
  const catchUp = row.catch_up;
  if (!isCatchUp(catchUp)) {
    throw new Error(`调度条目 ${row.id} 的 catchUp 无效：${catchUp}`);
  }
  return {
    id: row.id,
    name: row.name ?? null,
    cron: row.cron,
    timezone: row.timezone,
    text: row.text,
    memberId: row.member_id,
    sessionMode: row.session_mode,
    sessionId: row.session_id,
    resultSessionId: row.result_session_id ?? null,
    worktree: row.worktree,
    catchUp,
    paused: Number(row.paused) !== 0,
    createdAt: row.created_at,
    lastRun: row.last_run,
    resumedAt: row.resumed_at,
    anchorAt: row.anchor_at,
  };
}

/** 运行记录按外部数据收：触发方式、状态认不出的整行跳过，不让一行坏数据拖垮整张清单。 */
function toRun(row: RunRow): ScheduleRunRecord | null {
  const trigger = row.trigger;
  const status = row.status;
  if (!(SCHEDULE_RUN_TRIGGERS as readonly string[]).includes(trigger)) return null;
  if (!(SCHEDULE_RUN_STATUSES as readonly string[]).includes(status)) return null;
  return {
    id: row.id,
    scheduleId: row.schedule_id,
    taskId: row.task_id,
    sessionId: row.session_id,
    trigger: trigger as ScheduleRunTrigger,
    plannedAt: row.planned_at,
    startedAt: row.started_at,
    status: status as ScheduleRunStatus,
    finishedAt: row.finished_at,
    result: row.result,
    error: row.error,
  };
}

function columnNames(db: DatabaseSync, table: string): string[] {
  const columns = db.prepare(`SELECT name FROM pragma_table_info('${table}')`).all() as {
    name: string;
  }[];
  return columns.map((column) => column.name);
}

export function createSchedulesStore(store: Store): SchedulesStore {
  const db = store.db;
  const scheduleColumns = columnNames(db, 'schedules');
  const fields = scheduleColumns.map((name) => `"${name}"`).join(', ');
  const selectAll = db.prepare(`SELECT ${fields} FROM schedules ORDER BY created_at ASC, id ASC`);
  // 老库（迁移没走到 022）没有这两列：照旧按老列写，新字段只在内存里。
  const hasNewColumns =
    scheduleColumns.includes('name') && scheduleColumns.includes('result_session_id');
  const upsertRow = hasNewColumns
    ? db.prepare(`
    INSERT INTO schedules (
      id, cron, timezone, "text", member_id, session_mode, session_id, worktree,
      catch_up, paused, created_at, last_run, resumed_at, anchor_at, name, result_session_id
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      cron = excluded.cron,
      timezone = excluded.timezone,
      "text" = excluded."text",
      member_id = excluded.member_id,
      session_mode = excluded.session_mode,
      session_id = excluded.session_id,
      worktree = excluded.worktree,
      catch_up = excluded.catch_up,
      paused = excluded.paused,
      created_at = excluded.created_at,
      last_run = excluded.last_run,
      resumed_at = excluded.resumed_at,
      anchor_at = excluded.anchor_at,
      name = excluded.name,
      result_session_id = excluded.result_session_id
  `)
    : db.prepare(`
    INSERT INTO schedules (
      id, cron, timezone, "text", member_id, session_mode, session_id, worktree,
      catch_up, paused, created_at, last_run, resumed_at, anchor_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      cron = excluded.cron,
      timezone = excluded.timezone,
      "text" = excluded."text",
      member_id = excluded.member_id,
      session_mode = excluded.session_mode,
      session_id = excluded.session_id,
      worktree = excluded.worktree,
      catch_up = excluded.catch_up,
      paused = excluded.paused,
      created_at = excluded.created_at,
      last_run = excluded.last_run,
      resumed_at = excluded.resumed_at,
      anchor_at = excluded.anchor_at
  `);
  const deleteRow = db.prepare('DELETE FROM schedules WHERE id = ?');
  const hasRunsTable = columnNames(db, 'schedule_runs').length > 0;

  const put = (record: ScheduleRecord): void => {
    const base = [
      record.id,
      record.cron,
      record.timezone,
      record.text,
      record.memberId,
      record.sessionMode,
      record.sessionId,
      record.worktree,
      record.catchUp,
      record.paused ? 1 : 0,
      record.createdAt,
      record.lastRun,
      record.resumedAt,
      record.anchorAt,
    ] as const;
    if (hasNewColumns) {
      upsertRow.run(...base, record.name ?? null, record.resultSessionId ?? null);
    } else {
      upsertRow.run(...base);
    }
  };

  const base: SchedulesStore = {
    list: () => (selectAll.all() as unknown as ScheduleRow[]).map(toRecord),
    put,
    upsert: put,
    remove: (id) => Number(deleteRow.run(id).changes) > 0,
  };
  if (!hasRunsTable) {
    return base;
  }

  const selectRuns = db.prepare(
    `SELECT id, schedule_id, task_id, session_id, "trigger", planned_at, started_at, status,
       finished_at, result, error FROM schedule_runs ORDER BY started_at ASC, id ASC`,
  );
  const upsertRun = db.prepare(`
    INSERT INTO schedule_runs (
      id, schedule_id, task_id, session_id, "trigger", planned_at, started_at, status,
      finished_at, result, error
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      schedule_id = excluded.schedule_id,
      task_id = excluded.task_id,
      session_id = excluded.session_id,
      "trigger" = excluded."trigger",
      planned_at = excluded.planned_at,
      started_at = excluded.started_at,
      status = excluded.status,
      finished_at = excluded.finished_at,
      result = excluded.result,
      error = excluded.error
  `);
  const deleteRunsOf = db.prepare('DELETE FROM schedule_runs WHERE schedule_id = ?');
  const deleteRun = db.prepare('DELETE FROM schedule_runs WHERE schedule_id = ? AND id = ?');

  return {
    ...base,
    // 删定时任务时连运行记录一起删；用保存点包起来，外层有事务时也能套着用，不留孤儿记录。
    remove: (id) => {
      db.exec('SAVEPOINT schedule_remove');
      try {
        const removed = Number(deleteRow.run(id).changes) > 0;
        deleteRunsOf.run(id);
        db.exec('RELEASE schedule_remove');
        return removed;
      } catch (error) {
        db.exec('ROLLBACK TO schedule_remove');
        db.exec('RELEASE schedule_remove');
        throw error;
      }
    },
    listRuns: () =>
      (selectRuns.all() as unknown as RunRow[])
        .map(toRun)
        .filter((run): run is ScheduleRunRecord => run !== null),
    putRun: (run) => {
      upsertRun.run(
        run.id,
        run.scheduleId,
        run.taskId,
        run.sessionId,
        run.trigger,
        run.plannedAt,
        run.startedAt,
        run.status,
        run.finishedAt,
        run.result,
        run.error,
      );
    },
    removeRuns: (scheduleId, runIds) => {
      for (const runId of runIds) deleteRun.run(scheduleId, runId);
    },
  };
}
