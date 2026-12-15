import {
  TASK_CENTER_STORE_SERVICE,
  type TaskCenterEventRecord,
  type TaskCenterIncrementalLoaded,
  type TaskCenterLoaded,
  type TaskCenterStore,
} from '@feng/contracts';
import type { Store } from './db.js';

export { TASK_CENTER_STORE_SERVICE };
export type {
  TaskCenterEventRecord,
  TaskCenterIncrementalLoaded,
  TaskCenterLoaded,
  TaskCenterStore,
};

/** 存档按编号整份写回的任务：至少要编号和更新时间，别的字段原样存。 */
export interface TaskCenterSaveTask {
  readonly id: string;
  readonly updatedAt: number;
  readonly [key: string]: unknown;
}

/** meta 那一行在冲突列表里的记法（meta 是单行，没有任务编号）。 */
export const TASK_CENTER_META_CONFLICT = 'meta';

/** 一批按旧行版本做条件写（CAS）的期望值：填了哪件就只比对哪件，没填的整行覆盖（老调用方行为）。 */
export interface TaskCenterSaveExpected {
  /** 每件任务读出来时的 rev；没列的任务无条件整行覆盖。 */
  readonly tasks?: Readonly<Record<string, number>>;
  /** meta 那一行读出来时的 rev；不给就整份覆盖。 */
  readonly meta?: number;
}

/**
 * 存一批的结果：都写进去了回 ok；有旧 rev 对不上的回冲突，整个事务回滚、一件都没写。
 * meta 那一行冲突时，conflicts 里放 {@link TASK_CENTER_META_CONFLICT}。
 */
export type TaskCenterSaveResult =
  | { readonly ok: true; readonly stamp?: TaskCenterProbeStamp }
  | { readonly ok: false; readonly conflicts: readonly string[] };

/**
 * 库的轻量戳：meta 那一行的 rev（没存过算 0）、任务行数、各任务行 rev 之和。
 * 一条 SQL 取齐，不读 data 大字段；三样全一样就认为库自上次读过之后没人动过。
 */
export interface TaskCenterProbeStamp {
  readonly metaRev: number;
  readonly count: number;
  readonly revSum: number;
}

/** load 出来的东西，另带每行读出来时的 rev，save 用它做条件写。 */
export interface TaskCenterLoadedWithRevs extends TaskCenterLoaded {
  /** 每件任务读出来时的 rev，键是任务编号；跳过（读不出来）的行不在这里。 */
  readonly taskRevs: Readonly<Record<string, number>>;
  /** meta 那一行读出来时的 rev；没存过或读不出来时没有这个字段。 */
  readonly metaRev?: number;
}

/** 存档 + 已应用台账：同一个请求只应用一次，重放时先问 isApplied。 */
export interface TaskCenterAppliedStore extends TaskCenterStore {
  load(): TaskCenterLoadedWithRevs;
  /** 和任务、meta、事件同一个事务写回；给了请求编号就顺带记进台账，回滚时一起回滚。 */
  save(
    tasks: readonly TaskCenterSaveTask[],
    meta: unknown,
    events?: readonly TaskCenterEventRecord[],
    requestId?: string,
    expected?: TaskCenterSaveExpected,
  ): TaskCenterSaveResult;
  /** 记下这个请求已经应用过；已经记过的不报错、不改原来那条的时间。 */
  markApplied(requestId: string): void;
  isApplied(requestId: string): boolean;
  /** 事务里原子取一个只增不减的编号：两个连接交替取不重号，两个进程同时发布不撞号。 */
  allocateSeq(): number;
  /** 轻量戳：一条 SQL 取 meta 的 rev、任务行数和 rev 之和，查询前拿它判库变没变。 */
  probeStamp(): TaskCenterProbeStamp;
  /** 把一批已结束的件挪进归档表：每件按读出来时的 rev 条件挪，有一件对不上整批不挪。 */
  archiveTasks(
    entries: readonly TaskCenterArchiveEntry[],
    archivedAt: number,
  ): TaskCenterArchiveResult;
  /** 把归档里的几件原样挪回活跃表（重开、被新件依赖时用）；rev 往前加一，旧内存的条件写对不上。 */
  restoreArchived(ids: readonly string[]): readonly string[];
  /** 归档里有几件、归档的轻量戳（件数、最近一次挪进的时间、rev 之和）。 */
  archiveStamp(): TaskCenterArchiveStamp;
  /** 按结束时间新的在前取归档的视图项：offset 起取 limit 件。 */
  archivedPage(offset: number, limit: number): readonly unknown[];
  /** 按编号取归档的视图项；不在归档里的编号不回。 */
  archivedByIds(ids: readonly string[]): readonly unknown[];
  /** 归档里全部件的视图项，结束时间新的在前（按需出全文报告、统计、列整张板时用）。 */
  archivedTasks(): readonly unknown[];
  /** 归档里的编号和状态：判依赖、判重开时只查这一小列，不读大字段。 */
  archivedStatusOf(ids: readonly string[]): Readonly<Record<string, string>>;
}

/** 挪进归档的一件：编号、读出来时的 rev、给界面看的那份视图项和排序用的结束时间、序号、状态。 */
export interface TaskCenterArchiveEntry {
  readonly id: string;
  readonly rev: number;
  readonly view: unknown;
  readonly status: string;
  readonly finishedAt: number;
  readonly order: number;
}

/** 挪归档的结果：挪成了回挪了几件和挪完的库戳；有件被别处改过（rev 对不上）整批回滚。 */
export type TaskCenterArchiveResult =
  | { readonly ok: true; readonly archived: number; readonly stamp: TaskCenterProbeStamp }
  | { readonly ok: false; readonly conflicts: readonly string[] };

/** 归档表的轻量戳：三样都没变就认为归档没动过，统计不用重算。 */
export interface TaskCenterArchiveStamp {
  readonly count: number;
  readonly lastArchivedAt: number;
  readonly revSum: number;
}

interface TaskRow {
  readonly id?: string;
  readonly data: string;
  readonly rev: number;
}

interface MetaRow {
  readonly data: string;
  readonly rev: number;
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
  const selectTasks = db.prepare('SELECT id, data, rev FROM task_center_tasks ORDER BY rowid');
  // 按件读：先轻量读全表编号+版本（不读 data 大字段），再只查 rev 变了的几行的 data。
  const selectTaskRevs = db.prepare('SELECT id, rev FROM task_center_tasks');
  const selectTaskById = db.prepare('SELECT id, data, rev FROM task_center_tasks WHERE id = ?');
  const selectMeta = db.prepare('SELECT data, rev FROM task_center_meta WHERE slot = 1');
  // 没给旧 rev 的老调用方走这里：整行覆盖，rev 照常往前加一。
  const upsertTask = db.prepare(`
    INSERT INTO task_center_tasks (id, data, updated_at) VALUES (?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      data = excluded.data,
      updated_at = excluded.updated_at,
      rev = task_center_tasks.rev + 1
  `);
  // 给了旧 rev 走这里：只有库里还是那个 rev 才写进去，影响 0 行就是别人先写了。
  const casTask = db.prepare(
    'UPDATE task_center_tasks SET data = ?, updated_at = ?, rev = rev + 1 WHERE id = ? AND rev = ?',
  );
  const upsertMeta = db.prepare(`
    INSERT INTO task_center_meta (slot, data) VALUES (1, ?)
    ON CONFLICT(slot) DO UPDATE SET data = excluded.data, rev = task_center_meta.rev + 1
  `);
  const casMeta = db.prepare(
    'UPDATE task_center_meta SET data = ?, rev = rev + 1 WHERE slot = 1 AND rev = ?',
  );
  const bumpSeq = db.prepare('UPDATE task_center_seq SET value = value + 1 WHERE id = 1');
  const readSeq = db.prepare('SELECT value FROM task_center_seq WHERE id = 1');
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
  // 轻量戳：只读 rev 列和行数，不碰 data；读不读得出来的行都算，和别处直改库一个口径。
  const selectStamp = db.prepare(`
    SELECT
      COALESCE((SELECT rev FROM task_center_meta WHERE slot = 1), 0) AS meta_rev,
      COUNT(*) AS task_count,
      COALESCE(SUM(rev), 0) AS rev_sum
    FROM task_center_tasks
  `);
  // 归档：data 在库里原样搬，不经 JS 解析；条件是那一行还是读出来时的 rev。
  const insertArchive = db.prepare(`
    INSERT OR REPLACE INTO task_center_archive
      (id, status, finished_at, ord, rev, updated_at, archived_at, data, view)
    SELECT id, ?, ?, ?, rev, updated_at, ?, data, ? FROM task_center_tasks WHERE id = ? AND rev = ?
  `);
  const deleteArchivedTask = db.prepare('DELETE FROM task_center_tasks WHERE id = ? AND rev = ?');
  // 挪回：rev 往前加一，别处还拿着挪走前 rev 的旧内存时条件写对不上、会先重读。
  const restoreFromArchive = db.prepare(`
    INSERT INTO task_center_tasks (id, data, updated_at, rev)
    SELECT id, data, updated_at, rev + 1 FROM task_center_archive WHERE id = ?
    ON CONFLICT(id) DO NOTHING
  `);
  const deleteArchive = db.prepare('DELETE FROM task_center_archive WHERE id = ?');
  const selectArchiveStamp = db.prepare(`
    SELECT COUNT(*) AS n, COALESCE(MAX(archived_at), 0) AS last_at, COALESCE(SUM(rev), 0) AS rev_sum
    FROM task_center_archive
  `);
  const selectArchivePage = db.prepare(
    'SELECT view FROM task_center_archive ORDER BY finished_at DESC, ord DESC LIMIT ? OFFSET ?',
  );
  const selectArchiveById = db.prepare('SELECT view FROM task_center_archive WHERE id = ?');
  const selectArchiveStatus = db.prepare('SELECT status FROM task_center_archive WHERE id = ?');
  const selectArchiveViews = db.prepare(
    'SELECT view FROM task_center_archive ORDER BY finished_at DESC, ord DESC',
  );
  const parsedList = (rows: readonly { view?: string }[]) => {
    const out: unknown[] = [];
    for (const row of rows) {
      const text = row.view;
      if (typeof text !== 'string') continue;
      const value = parsed(text);
      if (value.ok && typeof value.value === 'object' && value.value !== null) {
        out.push(value.value);
      }
    }
    return out;
  };
  const stampNow = (): TaskCenterProbeStamp => {
    const row = selectStamp.get() as
      | { meta_rev: number | bigint; task_count: number | bigint; rev_sum: number | bigint }
      | undefined;
    return {
      metaRev: Number(row?.meta_rev ?? 0),
      count: Number(row?.task_count ?? 0),
      revSum: Number(row?.rev_sum ?? 0),
    };
  };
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
    // 按件重读：编号集合和读不出来的行都没变时，只查 rev 变了的几件，别的件连行都不读。
    loadSince(revs) {
      const metaRow = selectMeta.get() as MetaRow | undefined;
      const meta = metaRow === undefined ? null : parsed(metaRow.data);
      const metaOk = meta?.ok === true && typeof meta.value === 'object' && meta.value !== null;
      // 全表只读编号和 rev：不读、不解析 data，这是比整份 load 省下的大头。
      const rows = selectTaskRevs.all() as unknown as { id: string; rev: number }[];
      const taskRevs: Record<string, number> = {};
      const changedIds: string[] = [];
      for (const row of rows) {
        taskRevs[row.id] = row.rev;
        if (!Object.hasOwn(revs, row.id) || revs[row.id] !== row.rev) changedIds.push(row.id);
      }
      // 件数变了（新增或删件）：编号集合对不上，整份重读，不猜漏了哪件。
      if (
        rows.length !== Object.keys(revs).length ||
        changedIds.some((id) => !Object.hasOwn(revs, id))
      ) {
        return { ...this.load(), idsChanged: true };
      }
      const tasks: unknown[] = [];
      const skipped: string[] = [];
      // 只查变了的那几行的 data；没变的件连行都不读。
      for (const id of changedIds) {
        const row = selectTaskById.get(id) as TaskRow | undefined;
        if (row === undefined) continue;
        const value = parsed(row.data);
        const task = value.ok ? value.value : null;
        const shaped =
          typeof task === 'object' &&
          task !== null &&
          !Array.isArray(task) &&
          (task as { id?: unknown }).id === id;
        if (shaped) tasks.push(task);
        else skipped.push(id);
      }
      return {
        meta: metaOk ? meta.value : null,
        tasks,
        skipped,
        taskRevs,
        idsChanged: false,
        ...(meta !== null && !metaOk ? { metaBroken: true } : {}),
        ...(metaOk && metaRow !== undefined ? { metaRev: metaRow.rev } : {}),
      };
    },
    // 某一行读不出来不连累别的：跳过它、报出编号，那一行原样留着。
    load() {
      const metaRow = selectMeta.get() as MetaRow | undefined;
      const meta = metaRow === undefined ? null : parsed(metaRow.data);
      const tasks: unknown[] = [];
      const skipped: string[] = [];
      const taskRevs: Record<string, number> = {};
      for (const row of selectTasks.all() as unknown as TaskRow[]) {
        const value = parsed(row.data);
        // 解析得出、但不是这一行那件任务的（不是对象、编号对不上），也当读不出来。
        const task = value.ok ? value.value : null;
        const shaped =
          typeof task === 'object' &&
          task !== null &&
          !Array.isArray(task) &&
          (task as { id?: unknown }).id === row.id;
        if (shaped) {
          tasks.push(task);
          if (row.id !== undefined) taskRevs[row.id] = row.rev;
        } else {
          skipped.push(row.id ?? '');
        }
      }
      const metaOk = meta?.ok === true && typeof meta.value === 'object' && meta.value !== null;
      return {
        meta: metaOk ? meta.value : null,
        tasks,
        skipped,
        ...(meta !== null && !metaOk ? { metaBroken: true } : {}),
        taskRevs,
        // meta 读得出来才带 rev：读不出来时这个数也没用，调用方本来就不该照着写。
        ...(metaOk && metaRow !== undefined ? { metaRev: metaRow.rev } : {}),
      };
    },
    save(tasks, meta, events = [], requestId, expected) {
      const conflicts: string[] = [];
      db.exec('BEGIN IMMEDIATE');
      try {
        // 台账放在最前面：后面哪一步出错或撞车，这条记录跟着整个事务一起回滚，不会留下「记了没做」。
        if (requestId !== undefined) {
          insertApplied.run(requestId, Date.now());
        }
        for (const task of tasks) {
          const expectedRev = expected?.tasks?.[task.id];
          const data = JSON.stringify(task);
          if (expectedRev === undefined) {
            upsertTask.run(task.id, data, task.updatedAt);
          } else {
            const info = casTask.run(data, task.updatedAt, task.id, expectedRev);
            if (Number(info.changes) === 0) conflicts.push(task.id);
          }
        }
        const metaData = JSON.stringify(meta ?? null);
        if (expected?.meta === undefined) {
          upsertMeta.run(metaData);
        } else {
          const info = casMeta.run(metaData, expected.meta);
          if (Number(info.changes) === 0) conflicts.push(TASK_CENTER_META_CONFLICT);
        }
        // 有冲突就整批作废：不写一半，把冲突的编号回给调用方，由它重读重算。
        if (conflicts.length > 0) {
          db.exec('ROLLBACK');
          return { ok: false, conflicts };
        }
        for (const item of events) {
          insertEvent.run(item.taskId, item.at, item.actor, item.kind, item.text);
        }
        // 提交前在同一事务里取戳：就是这一批写完后的库，别的进程插不进这两步之间。
        const stamp = stampNow();
        db.exec('COMMIT');
        return { ok: true, stamp };
      } catch (error) {
        try {
          db.exec('ROLLBACK');
        } catch {
          // 事务可能已经被 SQLite 自己回滚。
        }
        throw error;
      }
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
    allocateSeq() {
      return transaction(() => {
        bumpSeq.run();
        const row = readSeq.get() as { value: number } | undefined;
        return row?.value ?? 0;
      });
    },
    probeStamp() {
      return stampNow();
    },
    archiveTasks(entries, archivedAt) {
      if (entries.length === 0) return { ok: true, archived: 0, stamp: stampNow() };
      const conflicts: string[] = [];
      db.exec('BEGIN IMMEDIATE');
      try {
        for (const entry of entries) {
          const info = insertArchive.run(
            entry.status,
            Math.trunc(entry.finishedAt),
            Math.trunc(entry.order),
            Math.trunc(archivedAt),
            JSON.stringify(entry.view ?? null),
            entry.id,
            entry.rev,
          );
          if (Number(info.changes) === 0) {
            conflicts.push(entry.id);
            continue;
          }
          deleteArchivedTask.run(entry.id, entry.rev);
        }
        // 有一件被别处改过或删了：整批不挪，调用方重读后下一轮再挑。
        if (conflicts.length > 0) {
          db.exec('ROLLBACK');
          return { ok: false, conflicts };
        }
        const stamp = stampNow();
        db.exec('COMMIT');
        return { ok: true, archived: entries.length, stamp };
      } catch (error) {
        try {
          db.exec('ROLLBACK');
        } catch {
          // 事务可能已经被 SQLite 自己回滚。
        }
        throw error;
      }
    },
    restoreArchived(ids) {
      if (ids.length === 0) return [];
      return transaction(() => {
        const restored: string[] = [];
        for (const id of new Set(ids)) {
          const info = restoreFromArchive.run(id);
          // 活跃表里已经有同号的行（别处刚挪回过）：归档那份也收掉，不留两份。
          if (Number(info.changes) > 0) restored.push(id);
          deleteArchive.run(id);
        }
        return restored;
      });
    },
    archiveStamp() {
      const row = selectArchiveStamp.get() as
        { n: number | bigint; last_at: number | bigint; rev_sum: number | bigint } | undefined;
      return {
        count: Number(row?.n ?? 0),
        lastArchivedAt: Number(row?.last_at ?? 0),
        revSum: Number(row?.rev_sum ?? 0),
      };
    },
    archivedPage(offset, limit) {
      const size = Math.max(0, Math.trunc(limit));
      if (size === 0) return [];
      const rows = selectArchivePage.all(size, Math.max(0, Math.trunc(offset))) as unknown as {
        view: string;
      }[];
      return parsedList(rows);
    },
    archivedByIds(ids) {
      const rows: { view: string }[] = [];
      for (const id of new Set(ids)) {
        const row = selectArchiveById.get(id) as { view: string } | undefined;
        if (row !== undefined) rows.push(row);
      }
      return parsedList(rows);
    },
    archivedTasks() {
      return parsedList(selectArchiveViews.all());
    },
    archivedStatusOf(ids) {
      const out: Record<string, string> = {};
      for (const id of new Set(ids)) {
        const row = selectArchiveStatus.get(id) as { status: string } | undefined;
        if (row !== undefined) out[id] = row.status;
      }
      return out;
    },
    recentEvents(limit, taskId) {
      const rows = (taskId === undefined
        ? selectRecent.all(limit)
        : selectRecentOfTask.all(taskId, limit)) as unknown as EventRow[];
      return rows.map(eventOf).reverse();
    },
  };
}
