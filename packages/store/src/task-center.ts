import {
  TASK_CENTER_STORE_SERVICE,
  type TaskCenterEventRecord,
  type TaskCenterLoaded,
  type TaskCenterStore,
} from '@feng/contracts';
import type { Store } from './db.js';

export { TASK_CENTER_STORE_SERVICE };
export type { TaskCenterEventRecord, TaskCenterLoaded, TaskCenterStore };

/** 存档 + 已应用台账：同一个请求只应用一次，重放时先问 isApplied。 */
export interface TaskCenterAppliedStore extends TaskCenterStore {
  /** 和任务、meta、事件同一个事务写回；给了请求编号就顺带记进台账，回滚时一起回滚。 */
  save(
    tasks: readonly { readonly id: string; readonly updatedAt: number }[],
    meta: unknown,
    events?: readonly TaskCenterEventRecord[],
    requestId?: string,
  ): void;
  /** 记下这个请求已经应用过；已经记过的不报错、不改原来那条的时间。 */
  markApplied(requestId: string): void;
  isApplied(requestId: string): boolean;
}

interface TaskRow {
  readonly id?: string;
  readonly data: string;
}

function parsed(data: string): { ok: true; value: unknown } | { ok: false } {
  try {
    return { ok: true, value: JSON.parse(data) as unknown };
  } catch {
    return { ok: false };
  }
}

interface EventRow {
  readonly seq: number;
  readonly task_id: string;
  readonly at: number;
  readonly actor: string;
  readonly kind: string;
  readonly text: string;
}

function eventOf(row: EventRow): TaskCenterEventRecord {
  return {
    seq: row.seq,
    taskId: row.task_id,
    at: row.at,
    actor: row.actor,
    kind: row.kind,
    text: row.text,
  };
}

export function createTaskCenterStore(store: Store): TaskCenterAppliedStore {
  const db = store.db;
  const selectTasks = db.prepare('SELECT id, data FROM task_center_tasks ORDER BY rowid');
  const selectMeta = db.prepare('SELECT data FROM task_center_meta WHERE slot = 1');
  const upsertTask = db.prepare(`
    INSERT INTO task_center_tasks (id, data, updated_at) VALUES (?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET data = excluded.data, updated_at = excluded.updated_at
  `);
  const upsertMeta = db.prepare(`
    INSERT INTO task_center_meta (slot, data) VALUES (1, ?)
    ON CONFLICT(slot) DO UPDATE SET data = excluded.data
  `);
  const insertEvent = db.prepare(
    'INSERT INTO task_center_events (task_id, at, actor, kind, text) VALUES (?, ?, ?, ?, ?)',
  );
  const selectRecent = db.prepare(
    'SELECT seq, task_id, at, actor, kind, text FROM task_center_events ORDER BY seq DESC LIMIT ?',
  );
  const selectRecentOfTask = db.prepare(
    'SELECT seq, task_id, at, actor, kind, text FROM task_center_events WHERE task_id = ? ORDER BY seq DESC LIMIT ?',
  );
  const insertApplied = db.prepare(
    'INSERT OR IGNORE INTO task_center_applied (request_id, applied_at) VALUES (?, ?)',
  );
  const selectApplied = db.prepare('SELECT 1 AS hit FROM task_center_applied WHERE request_id = ?');
  const transaction = <T>(run: () => T): T => {
    db.exec('BEGIN IMMEDIATE');
    try {
      const result = run();
      db.exec('COMMIT');
      return result;
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  };

  return {
    // 某一行读不出来不连累别的：跳过它、报出编号，那一行原样留着。
    load() {
      const metaRow = selectMeta.get() as TaskRow | undefined;
      const meta = metaRow === undefined ? null : parsed(metaRow.data);
      const tasks: unknown[] = [];
      const skipped: string[] = [];
      for (const row of selectTasks.all() as unknown as TaskRow[]) {
        const value = parsed(row.data);
        // 解析得出、但不是这一行那件任务的（不是对象、编号对不上），也当读不出来。
        const task = value.ok ? value.value : null;
        const shaped =
          typeof task === 'object' &&
          task !== null &&
          !Array.isArray(task) &&
          (task as { id?: unknown }).id === row.id;
        if (shaped) tasks.push(task);
        else skipped.push(row.id ?? '');
      }
      const metaOk = meta?.ok === true && typeof meta.value === 'object' && meta.value !== null;
      return {
        meta: metaOk ? meta.value : null,
        tasks,
        skipped,
        ...(meta !== null && !metaOk ? { metaBroken: true } : {}),
      };
    },
    save(tasks, meta, events = [], requestId) {
      transaction(() => {
        // 台账放在最前面：后面哪一步出错，这条记录跟着整个事务一起回滚，不会留下「记了没做」。
        if (requestId !== undefined) {
          insertApplied.run(requestId, Date.now());
        }
        for (const task of tasks) {
          upsertTask.run(task.id, JSON.stringify(task), task.updatedAt);
        }
        upsertMeta.run(JSON.stringify(meta ?? null));
        for (const item of events) {
          insertEvent.run(item.taskId, item.at, item.actor, item.kind, item.text);
        }
      });
    },
    appendEvents(events) {
      if (events.length === 0) return;
      transaction(() => {
        for (const item of events) {
          insertEvent.run(item.taskId, item.at, item.actor, item.kind, item.text);
        }
      });
    },
    markApplied(requestId) {
      transaction(() => {
        insertApplied.run(requestId, Date.now());
      });
    },
    isApplied(requestId) {
      return selectApplied.get(requestId) !== undefined;
    },
    recentEvents(limit, taskId) {
      const rows = (taskId === undefined
        ? selectRecent.all(limit)
        : selectRecentOfTask.all(taskId, limit)) as unknown as EventRow[];
      return rows.map(eventOf).reverse();
    },
  };
}
