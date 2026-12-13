import type { DatabaseSync } from 'node:sqlite';
import {
  WORKTREES_STORE_SERVICE,
  type WorktreeRecord,
  type WorktreeStatus,
  type WorktreeUndoItem,
} from '@feng/contracts';
import type { Store } from './db.js';

export { WORKTREES_STORE_SERVICE };

/** M18：列表记录附带工作副本备注。 */
export type WorktreeRecordWithNote = WorktreeRecord & { readonly note: string };

/** 落盘的是完整快照；给界面的 WorktreeUndoItem 只带预览和影响说明。 */
export type WorktreeUndoRecord = Omit<
  WorktreeUndoItem,
  'label' | 'impact' | 'beforePreview' | 'afterPreview'
> & {
  readonly beforeText: string | null;
  readonly afterText: string;
  readonly beforeHash: string | null;
  readonly afterHash: string;
};

export interface WorktreeUndoStateUpdate {
  readonly state: WorktreeUndoItem['state'];
  readonly reason: string;
  readonly undoneAt?: number | null;
}

/** 撤回记录分页：limit 不给就整表读，offset 跳过最新的若干条去取更早的。 */
export interface WorktreeUndoPage {
  readonly limit?: number;
  readonly offset?: number;
  /**
   * 只读写入记录：跳过 relative_path 等于这个标记的条目（插件借同一张表存的恢复点）。
   * 撤回中心按界面已显示的条数当偏移翻页，排除后偏移才和已显示条数对得上。
   */
  readonly excludeRelativePath?: string;
  /**
   * 只取 relative_path 等于这个值的条目（跟 excludeRelativePath 配对）：恢复点借同一张表存，
   * 按哨兵单独分页才不会被越来越多的写入记录挤掉。跟 excludeRelativePath 互斥。
   */
  readonly relativePath?: string;
}

/** 撤回记录计数的口径：和分页一样能排除恢复点这类借同一张表存的条目。 */
export interface WorktreeUndoCount {
  readonly excludeRelativePath?: string;
  /** 只数 relative_path 等于这个值的条目（恢复点按哨兵单独计数）。 */
  readonly relativePath?: string;
}

export interface WorktreeMergeUpdate {
  readonly status?: WorktreeStatus;
  readonly mergedCommit?: string | null;
  readonly preMergeHead?: string | null;
  readonly mergedAt?: number | null;
  readonly undoDeadline?: number | null;
}

export interface WorktreeStore {
  readonly list: () => readonly WorktreeRecordWithNote[];
  readonly getById: (id: string) => WorktreeRecordWithNote | null;
  readonly getByTask: (taskId: string) => WorktreeRecordWithNote | null;
  readonly insert: (record: WorktreeRecord) => void;
  readonly setStatus: (id: string, status: WorktreeStatus) => WorktreeRecordWithNote | null;
  readonly updateMerge: (id: string, update: WorktreeMergeUpdate) => WorktreeRecordWithNote | null;
  readonly setNote: (id: string, note: string) => WorktreeRecordWithNote | null;
  readonly remove: (id: string) => boolean;
  /** 写入撤销快照：插件从写命令里记，不扫目录、不猜用户文件。 */
  readonly insertUndo: (entry: WorktreeUndoRecord) => void;
  /** 撤回记录按时间倒序；不给 page 就整表读，给了就按 limit/offset 取一页。 */
  readonly listUndo: (
    worktreeId?: string,
    page?: WorktreeUndoPage,
  ) => readonly WorktreeUndoRecord[];
  /** 撤回记录总数：界面据此写「还有 N 条」，分页时不必把整表读出来。 */
  readonly countUndo: (worktreeId?: string, options?: WorktreeUndoCount) => number;
  /** 恢复点里每件任务最早一条的编号：按 taskId 分组取 createdAt 最小，没有 taskId 的不算。 */
  readonly listCheckpointFirstIds: (relativePath: string) => readonly string[];
  readonly getUndo: (id: string) => WorktreeUndoRecord | null;
  readonly updateUndo: (id: string, update: WorktreeUndoStateUpdate) => WorktreeUndoRecord | null;
  /** 合并/删副本时把仍可撤销的条目标成失效，不让他们换了状态还能假装能撤。 */
  readonly markUndoByWorktree: (
    worktreeId: string,
    update: WorktreeUndoStateUpdate,
  ) => readonly WorktreeUndoRecord[];
  /** 恢复点撤回后按副本和创建时间批量标已撤回，一条语句完成，避免逐条更新中途漏标。 */
  readonly markUndoneByWorktreeSince: (
    worktreeId: string,
    since: number,
    update: WorktreeUndoStateUpdate,
  ) => number;
}

interface WorktreeRow {
  readonly id: string;
  readonly task_id: string;
  readonly member_id: string;
  readonly repo_path: string;
  readonly worktree_path: string;
  readonly branch: string;
  readonly base_ref: string;
  readonly allowed_paths: string;
  readonly status: string;
  readonly created_at: number;
  readonly merged_commit: string | null;
  readonly pre_merge_head: string | null;
  readonly merged_at: number | null;
  readonly undo_deadline: number | null;
  readonly note: string;
}

function toRecord(row: WorktreeRow): WorktreeRecordWithNote {
  const rawAllowedPaths: unknown = JSON.parse(row.allowed_paths);
  if (
    !Array.isArray(rawAllowedPaths) ||
    !rawAllowedPaths.every((item) => typeof item === 'string')
  ) {
    throw new Error(`工作副本 ${row.id} 的 allowed_paths 不是字符串数组`);
  }
  const status = row.status;
  if (
    status !== 'active' &&
    status !== 'missing' &&
    status !== 'needs_decision' &&
    status !== 'merged' &&
    status !== 'discarded'
  ) {
    throw new Error(`工作副本 ${row.id} 的状态无效：${status}`);
  }
  return {
    id: row.id,
    taskId: row.task_id,
    memberId: row.member_id,
    repoPath: row.repo_path,
    worktreePath: row.worktree_path,
    branch: row.branch,
    baseRef: row.base_ref,
    allowedPaths: rawAllowedPaths,
    status,
    createdAt: Number(row.created_at),
    mergedCommit: row.merged_commit,
    preMergeHead: row.pre_merge_head,
    mergedAt: row.merged_at === null ? null : Number(row.merged_at),
    undoDeadline: row.undo_deadline === null ? null : Number(row.undo_deadline),
    note: row.note,
  };
}

interface WorktreeUndoRow {
  readonly id: string;
  readonly worktree_id: string;
  readonly task_id: string;
  readonly member_id: string;
  readonly path: string;
  readonly relative_path: string;
  readonly conversation_id: string | undefined;
  readonly kind: string;
  readonly risk: string;
  readonly state: string;
  readonly reason: string;
  readonly before_text: string | null;
  readonly after_text: string;
  readonly before_hash: string | null;
  readonly after_hash: string;
  readonly created_at: number;
  readonly deadline: number;
  readonly undone_at: number | null;
}

function isOneOf(value: string, allowed: readonly string[]): boolean {
  return allowed.includes(value);
}

function toUndoRecord(row: WorktreeUndoRow): WorktreeUndoRecord {
  const { kind, risk, state } = row;
  if (
    !isOneOf(kind, ['create', 'overwrite', 'delete']) ||
    !isOneOf(risk, ['danger']) ||
    !isOneOf(state, ['available', 'merged', 'undone', 'stale'])
  ) {
    throw new Error(`工作副本撤销记录 ${row.id} 的字段无效：${kind}/${risk}/${state}`);
  }
  return {
    id: row.id,
    worktreeId: row.worktree_id,
    taskId: row.task_id,
    memberId: row.member_id,
    path: row.path,
    relativePath: row.relative_path,
    conversationId: row.conversation_id ?? '',
    kind: kind as WorktreeUndoItem['kind'],
    risk: risk as WorktreeUndoItem['risk'],
    state: state as WorktreeUndoItem['state'],
    reason: row.reason,
    beforeText: row.before_text,
    afterText: row.after_text,
    beforeHash: row.before_hash,
    afterHash: row.after_hash,
    createdAt: Number(row.created_at),
    deadline: Number(row.deadline),
    undoneAt: row.undone_at === null ? null : Number(row.undone_at),
  };
}

function columnList(db: DatabaseSync, table: string): string {
  const columns = db.prepare(`SELECT name FROM pragma_table_info('${table}')`).all() as {
    name: string;
  }[];
  return columns.map((column) => column.name).join(', ');
}

export function createWorktreeStore(store: Store): WorktreeStore {
  const db = store.db;
  const fields = columnList(db, 'worktrees');
  const undoFields = columnList(db, 'worktree_undo_entries');
  // 020 之前建的库没有 conversation_id：写入语句按实际列拼，旧库照旧能写能读。
  const undoHasConversationId = undoFields.split(', ').includes('conversation_id');
  const selectByTask = db.prepare(
    `SELECT ${fields} FROM worktrees WHERE task_id = ? ORDER BY created_at DESC LIMIT 1`,
  );
  const selectById = db.prepare(`SELECT ${fields} FROM worktrees WHERE id = ?`);
  const selectAll = db.prepare(`SELECT ${fields} FROM worktrees ORDER BY created_at ASC, id ASC`);
  const insertRow = db.prepare(
    `INSERT INTO worktrees (
      id, task_id, member_id, repo_path, worktree_path, branch, base_ref,
      allowed_paths, status, created_at, merged_commit, pre_merge_head, merged_at, undo_deadline
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  const updateStatus = db.prepare('UPDATE worktrees SET status = ? WHERE id = ?');
  const updateMergeFields = db.prepare(
    `UPDATE worktrees SET
      status = ?,
      merged_commit = ?,
      pre_merge_head = ?,
      merged_at = ?,
      undo_deadline = ?
    WHERE id = ?`,
  );
  const updateNote = db.prepare(`UPDATE worktrees SET note = substr(?, 1, 200) WHERE id = ?`);
  const deleteRow = db.prepare('DELETE FROM worktrees WHERE id = ?');
  const selectUndoById = db.prepare(`SELECT ${undoFields} FROM worktree_undo_entries WHERE id = ?`);
  // 分页交给 SQL：limit 给 -1 就是整表读，不在这里写死上限，否则更早的记录永远取不到。
  const selectUndoAll = db.prepare(
    `SELECT ${undoFields} FROM worktree_undo_entries
     ORDER BY created_at DESC, id DESC LIMIT ? OFFSET ?`,
  );
  const selectUndoByWorktree = db.prepare(
    `SELECT ${undoFields} FROM worktree_undo_entries WHERE worktree_id = ?
     ORDER BY created_at DESC, id DESC LIMIT ? OFFSET ?`,
  );
  const countUndoAll = db.prepare('SELECT COUNT(*) AS total FROM worktree_undo_entries');
  const countUndoByWorktree = db.prepare(
    'SELECT COUNT(*) AS total FROM worktree_undo_entries WHERE worktree_id = ?',
  );
  // 撤回中心只数写入记录：排除恢复点（relative_path 是哨兵）后再分页和计数，偏移才对得齐。
  const selectUndoAllWithoutPath = db.prepare(
    `SELECT ${undoFields} FROM worktree_undo_entries WHERE relative_path <> ?
     ORDER BY created_at DESC, id DESC LIMIT ? OFFSET ?`,
  );
  const selectUndoByWorktreeWithoutPath = db.prepare(
    `SELECT ${undoFields} FROM worktree_undo_entries WHERE worktree_id = ? AND relative_path <> ?
     ORDER BY created_at DESC, id DESC LIMIT ? OFFSET ?`,
  );
  const countUndoAllWithoutPath = db.prepare(
    'SELECT COUNT(*) AS total FROM worktree_undo_entries WHERE relative_path <> ?',
  );
  const countUndoByWorktreeWithoutPath = db.prepare(
    'SELECT COUNT(*) AS total FROM worktree_undo_entries WHERE worktree_id = ? AND relative_path <> ?',
  );
  // 恢复点借同一张表存：按哨兵只取恢复点自己分页和计数，写入记录再多也挤不掉。
  const selectUndoAllWithPath = db.prepare(
    `SELECT ${undoFields} FROM worktree_undo_entries WHERE relative_path = ?
     ORDER BY created_at DESC, id DESC LIMIT ? OFFSET ?`,
  );
  const selectUndoByWorktreeWithPath = db.prepare(
    `SELECT ${undoFields} FROM worktree_undo_entries WHERE worktree_id = ? AND relative_path = ?
     ORDER BY created_at DESC, id DESC LIMIT ? OFFSET ?`,
  );
  const countUndoAllWithPath = db.prepare(
    'SELECT COUNT(*) AS total FROM worktree_undo_entries WHERE relative_path = ?',
  );
  const countUndoByWorktreeWithPath = db.prepare(
    'SELECT COUNT(*) AS total FROM worktree_undo_entries WHERE worktree_id = ? AND relative_path = ?',
  );
  // 每件任务最早那条恢复点的编号：createdAt 最小、同一刻取 id 最小；没有 taskId 的不算。
  // 在 SQL 里算，只把每件任务一条的编号带回来，不把全部恢复点读进内存。
  const selectCheckpointFirstIds = db.prepare(
    `SELECT e1.id AS id FROM worktree_undo_entries e1
     WHERE e1.relative_path = ? AND e1.task_id IS NOT NULL AND e1.task_id <> ''
       AND NOT EXISTS (
         SELECT 1 FROM worktree_undo_entries e2
         WHERE e2.relative_path = ? AND e2.task_id = e1.task_id
           AND (e2.created_at < e1.created_at OR (e2.created_at = e1.created_at AND e2.id < e1.id))
       )`,
  );
  const insertUndoRow = db.prepare(
    undoHasConversationId
      ? `INSERT INTO worktree_undo_entries (
      id, worktree_id, task_id, member_id, path, relative_path, conversation_id, kind, risk, state, reason,
      before_text, after_text, before_hash, after_hash, created_at, deadline, undone_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      : `INSERT INTO worktree_undo_entries (
      id, worktree_id, task_id, member_id, path, relative_path, kind, risk, state, reason,
      before_text, after_text, before_hash, after_hash, created_at, deadline, undone_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  const updateUndoState = db.prepare(
    `UPDATE worktree_undo_entries SET state = ?, reason = ?, undone_at = ? WHERE id = ?`,
  );
  const markUndoRows = db.prepare(
    `UPDATE worktree_undo_entries SET state = ?, reason = ?, undone_at = ?
     WHERE worktree_id = ? AND state = 'available'`,
  );
  const markUndoneSinceRows = db.prepare(
    `UPDATE worktree_undo_entries SET state = ?, reason = ?, undone_at = ?
     WHERE worktree_id = ? AND created_at > ? AND state = 'available'`,
  );

  const first = (statement: ReturnType<DatabaseSync['prepare']>, ...params: string[]) => {
    const row = statement.get(...params);
    return row === undefined || row === null ? null : toRecord(row as unknown as WorktreeRow);
  };
  const firstUndo = (statement: ReturnType<DatabaseSync['prepare']>, ...params: string[]) => {
    const row = statement.get(...params);
    return row === undefined || row === null
      ? null
      : toUndoRecord(row as unknown as WorktreeUndoRow);
  };
  const listUndoRows = (
    statement: ReturnType<DatabaseSync['prepare']>,
    ...params: (string | number)[]
  ) => (statement.all(...params) as unknown as WorktreeUndoRow[]).map(toUndoRecord);
  /** 分页参数转成 SQL：没给 limit 用 -1（SQLite 里等于不限制），offset 缺省从最新的开始。 */
  const pageWindow = (page?: WorktreeUndoPage): { limit: number; offset: number } => {
    const rawLimit = page?.limit;
    const rawOffset = page?.offset;
    const limit =
      rawLimit === undefined || !Number.isFinite(rawLimit) || rawLimit < 0
        ? -1
        : Math.floor(rawLimit);
    const offset =
      rawOffset === undefined || !Number.isFinite(rawOffset) || rawOffset < 0
        ? 0
        : Math.floor(rawOffset);
    return { limit, offset };
  };
  const countOf = (statement: ReturnType<DatabaseSync['prepare']>, ...params: string[]) => {
    const row = statement.get(...params);
    const total = row === undefined || row === null ? 0 : Number((row as { total: unknown }).total);
    return Number.isFinite(total) ? total : 0;
  };

  return {
    list: () => (selectAll.all() as unknown as WorktreeRow[]).map(toRecord),
    getById: (id) => first(selectById, id),
    getByTask: (taskId) => first(selectByTask, taskId),
    insert: (record) => {
      insertRow.run(
        record.id,
        record.taskId,
        record.memberId,
        record.repoPath,
        record.worktreePath,
        record.branch,
        record.baseRef,
        JSON.stringify([...record.allowedPaths]),
        record.status,
        record.createdAt,
        record.mergedCommit,
        record.preMergeHead,
        record.mergedAt,
        record.undoDeadline,
      );
    },
    setStatus: (id, status) => {
      const result = updateStatus.run(status, id);
      return Number(result.changes) > 0 ? first(selectById, id) : null;
    },
    updateMerge: (id, update) => {
      const current = first(selectById, id);
      if (current === null) {
        return null;
      }
      const result = updateMergeFields.run(
        update.status ?? current.status,
        update.mergedCommit === undefined ? current.mergedCommit : update.mergedCommit,
        update.preMergeHead === undefined ? current.preMergeHead : update.preMergeHead,
        update.mergedAt === undefined ? current.mergedAt : update.mergedAt,
        update.undoDeadline === undefined ? current.undoDeadline : update.undoDeadline,
        id,
      );
      return Number(result.changes) > 0 ? first(selectById, id) : null;
    },
    setNote: (id, note) => {
      const result = updateNote.run(note, id);
      return Number(result.changes) > 0 ? first(selectById, id) : null;
    },
    remove: (id) => Number(deleteRow.run(id).changes) > 0,
    insertUndo: (entry) => {
      const values: (string | number | null)[] = [
        entry.id,
        entry.worktreeId,
        entry.taskId,
        entry.memberId,
        entry.path,
        entry.relativePath,
      ];
      if (undoHasConversationId) {
        values.push(entry.conversationId ?? '');
      }
      values.push(
        entry.kind,
        entry.risk,
        entry.state,
        entry.reason,
        entry.beforeText,
        entry.afterText,
        entry.beforeHash,
        entry.afterHash,
        entry.createdAt,
        entry.deadline,
        entry.undoneAt,
      );
      insertUndoRow.run(...values);
    },
    listUndo: (worktreeId, page) => {
      const { limit, offset } = pageWindow(page);
      const relativePath = page?.relativePath;
      if (relativePath !== undefined) {
        return worktreeId === undefined
          ? listUndoRows(selectUndoAllWithPath, relativePath, limit, offset)
          : listUndoRows(selectUndoByWorktreeWithPath, worktreeId, relativePath, limit, offset);
      }
      const excludeRelativePath = page?.excludeRelativePath;
      if (excludeRelativePath === undefined) {
        return worktreeId === undefined
          ? listUndoRows(selectUndoAll, limit, offset)
          : listUndoRows(selectUndoByWorktree, worktreeId, limit, offset);
      }
      return worktreeId === undefined
        ? listUndoRows(selectUndoAllWithoutPath, excludeRelativePath, limit, offset)
        : listUndoRows(
            selectUndoByWorktreeWithoutPath,
            worktreeId,
            excludeRelativePath,
            limit,
            offset,
          );
    },
    countUndo: (worktreeId, options) => {
      const relativePath = options?.relativePath;
      if (relativePath !== undefined) {
        return worktreeId === undefined
          ? countOf(countUndoAllWithPath, relativePath)
          : countOf(countUndoByWorktreeWithPath, worktreeId, relativePath);
      }
      const excludeRelativePath = options?.excludeRelativePath;
      if (excludeRelativePath === undefined) {
        return worktreeId === undefined
          ? countOf(countUndoAll)
          : countOf(countUndoByWorktree, worktreeId);
      }
      return worktreeId === undefined
        ? countOf(countUndoAllWithoutPath, excludeRelativePath)
        : countOf(countUndoByWorktreeWithoutPath, worktreeId, excludeRelativePath);
    },
    listCheckpointFirstIds: (relativePath) =>
      (selectCheckpointFirstIds.all(relativePath, relativePath) as { id: string }[]).map(
        (row) => row.id,
      ),
    getUndo: (id) => firstUndo(selectUndoById, id),
    updateUndo: (id, update) => {
      const result = updateUndoState.run(
        update.state,
        update.reason,
        update.undoneAt === undefined ? null : update.undoneAt,
        id,
      );
      return Number(result.changes) > 0 ? firstUndo(selectUndoById, id) : null;
    },
    markUndoByWorktree: (worktreeId, update) => {
      markUndoRows.run(
        update.state,
        update.reason,
        update.undoneAt === undefined ? null : update.undoneAt,
        worktreeId,
      );
      return listUndoRows(selectUndoByWorktree, worktreeId, -1, 0);
    },
    markUndoneByWorktreeSince: (worktreeId, since, update) => {
      const result = markUndoneSinceRows.run(
        update.state,
        update.reason,
        update.undoneAt === undefined ? null : update.undoneAt,
        worktreeId,
        since,
      );
      return Number(result.changes);
    },
  };
}
