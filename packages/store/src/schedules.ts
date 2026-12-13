import type { DatabaseSync } from 'node:sqlite';
import { SCHEDULES_STORE_SERVICE, type ScheduleRecord, type SchedulesStore } from '@feng/contracts';
import type { Store } from './db.js';

export { SCHEDULES_STORE_SERVICE };
export type { ScheduleRecord, SchedulesStore };

interface ScheduleRow {
  readonly id: string;
  readonly cron: string;
  readonly timezone: string;
  readonly text: string;
  readonly member_id: string;
  readonly session_mode: string;
  readonly session_id: string | null;
  readonly worktree: string | null;
  readonly catch_up: string;
  readonly paused: number;
  readonly created_at: string;
  readonly last_run: string | null;
  readonly resumed_at: string | null;
  readonly anchor_at: string | null;
}

function toRecord(row: ScheduleRow): ScheduleRecord {
  const catchUp = row.catch_up;
  if (catchUp !== 'skip' && catchUp !== 'latest') {
    throw new Error(`调度条目 ${row.id} 的 catchUp 无效：${catchUp}`);
  }
  return {
    id: row.id,
    cron: row.cron,
    timezone: row.timezone,
    text: row.text,
    memberId: row.member_id,
    sessionMode: row.session_mode,
    sessionId: row.session_id,
    worktree: row.worktree,
    catchUp,
    paused: Number(row.paused) !== 0,
    createdAt: row.created_at,
    lastRun: row.last_run,
    resumedAt: row.resumed_at,
    anchorAt: row.anchor_at,
  };
}

function columnList(db: DatabaseSync): string {
  const columns = db.prepare("SELECT name FROM pragma_table_info('schedules')").all() as {
    name: string;
  }[];
  return columns.map((column) => `"${column.name}"`).join(', ');
}

export function createSchedulesStore(store: Store): SchedulesStore {
  const db = store.db;
  const fields = columnList(db);
  const selectAll = db.prepare(`SELECT ${fields} FROM schedules ORDER BY created_at ASC, id ASC`);
  const upsertRow = db.prepare(`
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

  const put = (record: ScheduleRecord): void => {
    upsertRow.run(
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
    );
  };

  return {
    list: () => (selectAll.all() as unknown as ScheduleRow[]).map(toRecord),
    put,
    upsert: put,
    remove: (id) => Number(deleteRow.run(id).changes) > 0,
  };
}
