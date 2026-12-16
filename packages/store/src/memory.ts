import type { DatabaseSync } from 'node:sqlite';
import type {
  MemoryBlock,
  MemoryCapacity,
  MemoryChange,
  MemoryScope,
  MemoryUndoResult,
  MemoryWriteInput,
  MemoryWriteResult,
} from '@feng/contracts';
import { checkpointWal, type Store, type WalCheckpointResult } from './db.js';

export const MEMORY_STORE_SERVICE = 'memory:store';
export const DEFAULT_MEMORY_LIMIT_BYTES = 8192;
export const DEFAULT_MEMORY_LIMIT_LINES = 200;
const WARN_RATIO = 0.8;

interface BlockRow {
  readonly id: string;
  readonly scope: string;
  readonly group_id: string;
  readonly member_id: string;
  readonly label: string;
  readonly content: string;
  readonly version: number;
  readonly limit_bytes: number;
  readonly limit_lines: number;
  readonly updated_at: number;
  /** 有值表示软删，日常读取不返回这些块；撤回中心靠它找回。 */
  readonly deleted_at: number | null;
}

interface ChangeRow {
  readonly id: string;
  readonly block_id: string;
  readonly version: number;
  readonly before_text: string;
  readonly after_text: string;
  readonly actor: string;
  readonly created_at: number;
}

export type MemoryRedactor = (text: string) => string;
export type MemorySecretFinder = (text: string) => readonly { readonly rule: string }[];

export interface MemoryStore {
  list(): readonly MemoryBlock[];
  get(id: string): MemoryBlock | null;
  read(scope: MemoryScope, groupId: string, memberId: string, label: string): MemoryBlock | null;
  /** 共享存储键：跨群共享时 group_id 留空，隔离时带群编号。 */
  storageGroupId(scope: MemoryScope, groupId: string, shareAcrossGroups: boolean): string;
  write(input: MemoryWriteInput): MemoryWriteResult;
  undo(blockId: string, actor: string, expectedVersion: number): MemoryUndoResult;
  /** 软删一条便签：正文留空、打删除标记，删除前的内容留在改动日志里供撤销找回。 */
  remove(blockId: string, actor: string, expectedVersion: number): MemoryUndoResult;
  /** 只列已删的便签，供撤回中心的「记忆」段用；list/get/read 默认不含它们。 */
  listDeleted(): readonly MemoryBlock[];
  capacity(blockId: string): MemoryCapacity | null;
  changes(blockId: string): readonly MemoryChange[];
  /**
   * 把记忆所在数据库（settings.db）的 WAL 日志并回库文件：数据仓库提交前调一次（走查 104）。
   * 可选：只给记忆插件上传远程用，测试里的假存储可以不实现。
   */
  checkpoint?(): WalCheckpointResult;
}

function toBlock(row: BlockRow): MemoryBlock {
  const scope = row.scope;
  if (scope !== 'group' && scope !== 'member') {
    throw new Error(`记忆块 ${row.id} 的 scope 无效：${scope}`);
  }
  return {
    id: row.id,
    scope,
    groupId: row.group_id,
    memberId: row.member_id,
    label: row.label,
    content: row.content,
    version: Number(row.version),
    limitBytes: Number(row.limit_bytes),
    limitLines: Number(row.limit_lines),
    updatedAt: Number(row.updated_at),
  };
}

function toChange(row: ChangeRow): MemoryChange {
  return {
    id: row.id,
    blockId: row.block_id,
    version: Number(row.version),
    beforeText: row.before_text,
    afterText: row.after_text,
    actor: row.actor,
    createdAt: Number(row.created_at),
  };
}

function countLines(text: string): number {
  if (text === '') {
    return 0;
  }
  return text.split(/\r\n|\n|\r/).length;
}

function byteLength(text: string): number {
  return Buffer.byteLength(text, 'utf8');
}

function nextId(
  db: DatabaseSync,
  table: 'memory_blocks' | 'memory_changes',
  prefix: string,
): string {
  const row = db
    .prepare(
      `SELECT COALESCE(MAX(CAST(SUBSTR(id, ?) AS INTEGER)), 0) AS n FROM ${table} WHERE id LIKE ?`,
    )
    .get(prefix.length + 1, `${prefix}%`) as Record<string, unknown>;
  return `${prefix}${Number(row['n']) + 1}`;
}

export interface MemoryStoreDependencies {
  readonly redact: MemoryRedactor;
  readonly findSecrets: MemorySecretFinder;
  readonly now?: () => number;
}

export function createMemoryStore(
  store: Store,
  dependencies: MemoryStoreDependencies,
): MemoryStore {
  const db = store.db;
  const now = dependencies.now ?? Date.now;
  const selectAll = db.prepare(
    'SELECT * FROM memory_blocks WHERE deleted_at IS NULL ORDER BY updated_at ASC, id ASC',
  );
  // 撤销与删除内部要能取到已删块，所以对外的 get/read/list 另用带 deleted_at 过滤的语句。
  const selectById = db.prepare('SELECT * FROM memory_blocks WHERE id = ?');
  const selectVisibleById = db.prepare(
    'SELECT * FROM memory_blocks WHERE id = ? AND deleted_at IS NULL',
  );
  const selectByKey = db.prepare(
    'SELECT * FROM memory_blocks WHERE deleted_at IS NULL AND scope = ? AND group_id = ? AND member_id = ? AND label = ? ORDER BY id ASC LIMIT 1',
  );
  const selectDeleted = db.prepare(
    'SELECT * FROM memory_blocks WHERE deleted_at IS NOT NULL ORDER BY updated_at ASC, id ASC',
  );
  const selectChanges = db.prepare(
    'SELECT * FROM memory_changes WHERE block_id = ? ORDER BY version ASC, created_at ASC',
  );
  const insertBlock = db.prepare(
    `INSERT INTO memory_blocks (
      id, scope, group_id, member_id, label, content, version, limit_bytes, limit_lines, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?, ?)`,
  );
  const updateBlock = db.prepare(
    'UPDATE memory_blocks SET content = ?, version = ?, updated_at = ? WHERE id = ? AND version = ?',
  );
  const insertChange = db.prepare(
    `INSERT INTO memory_changes (
      id, block_id, version, before_text, after_text, actor, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?)`,
  );
  // 撤销删除时把 deleted_at 清空，正文取改动日志里删除前那一版。
  const rollbackBlock = db.prepare(
    'UPDATE memory_blocks SET content = ?, deleted_at = NULL, version = ?, updated_at = ? WHERE id = ? AND version = ?',
  );
  const removeBlock = db.prepare(
    "UPDATE memory_blocks SET content = '', deleted_at = ?, version = ?, updated_at = ? WHERE id = ? AND version = ? AND deleted_at IS NULL",
  );

  function first(
    statement: ReturnType<DatabaseSync['prepare']>,
    ...params: readonly unknown[]
  ): MemoryBlock | null {
    const row = statement.get(...(params as never[])) as BlockRow | undefined;
    return row === undefined ? null : toBlock(row);
  }

  function storageGroupId(scope: MemoryScope, groupId: string, shareAcrossGroups: boolean): string {
    return scope === 'group' ? groupId : shareAcrossGroups ? '' : groupId;
  }

  function recordChange(
    block: MemoryBlock,
    before: string,
    after: string,
    actor: string,
  ): MemoryChange {
    const change: MemoryChange = {
      id: nextId(db, 'memory_changes', 'mc-'),
      blockId: block.id,
      version: block.version,
      beforeText: before,
      afterText: after,
      actor,
      createdAt: now(),
    };
    insertChange.run(
      change.id,
      change.blockId,
      change.version,
      change.beforeText,
      change.afterText,
      change.actor,
      change.createdAt,
    );
    return change;
  }

  function write(input: MemoryWriteInput): MemoryWriteResult {
    const limitBytes = input.limitBytes ?? DEFAULT_MEMORY_LIMIT_BYTES;
    const limitLines = input.limitLines ?? DEFAULT_MEMORY_LIMIT_LINES;
    const masked = dependencies.redact(input.content);
    const hits = dependencies.findSecrets(masked);
    if (hits.length > 0) {
      return {
        ok: false,
        code: 'memory-secret-still-present',
        error: `打码后仍有密钥命中：${hits.map((hit) => hit.rule).join('、')}；本次写入已回滚`,
      };
    }
    const usedBytes = byteLength(masked);
    const usedLines = countLines(masked);
    const exceededBytes = Math.max(0, usedBytes - limitBytes);
    const exceededLines = Math.max(0, usedLines - limitLines);
    if (exceededBytes > 0 || exceededLines > 0) {
      return {
        ok: false,
        code: 'memory-capacity-exceeded',
        error: `记忆块超限：字节超出 ${exceededBytes}（上限 ${limitBytes}），行数超出 ${exceededLines}（上限 ${limitLines}）`,
        exceededBytes,
        exceededLines,
      };
    }
    const existing = selectByKey.get(input.scope, input.groupId, input.memberId, input.label) as
      BlockRow | undefined;
    const actor = input.actor === undefined || input.actor === '' ? 'unknown' : input.actor;
    db.exec('BEGIN IMMEDIATE');
    try {
      let block: MemoryBlock;
      let beforeText = '';
      if (existing === undefined) {
        if (input.expectedVersion !== 0) {
          throw Object.assign(
            new Error(`记忆块版本对不上：库里还没有这一块，传来的版本是 ${input.expectedVersion}`),
            {
              code: 'memory-version-conflict',
              current: null,
            },
          );
        }
        const id = nextId(db, 'memory_blocks', 'mb-');
        insertBlock.run(
          id,
          input.scope,
          input.groupId,
          input.memberId,
          input.label,
          masked,
          limitBytes,
          limitLines,
          now(),
        );
        block = first(selectById, id)!;
      } else {
        block = toBlock(existing);
        if (input.expectedVersion !== block.version) {
          throw Object.assign(
            new Error(
              `记忆块版本对不上：传来 ${input.expectedVersion}，库里是 ${block.version}；库里内容：${block.content}`,
            ),
            { code: 'memory-version-conflict', current: block },
          );
        }
        const result = updateBlock.run(masked, block.version + 1, now(), block.id, block.version);
        if (Number(result.changes) === 0) {
          const current = first(selectById, block.id)!;
          throw Object.assign(
            new Error(
              `记忆块版本对不上：传来 ${input.expectedVersion}，库里是 ${current.version}；库里内容：${current.content}`,
            ),
            { code: 'memory-version-conflict', current },
          );
        }
        beforeText = block.content;
        block = first(selectById, block.id)!;
      }
      recordChange(block, beforeText, block.content, actor);
      const persisted = first(selectById, block.id)!;
      const persistedHits = dependencies.findSecrets(persisted.content);
      if (persistedHits.length > 0) {
        throw Object.assign(
          new Error(
            `落盘复查还有密钥命中：${persistedHits.map((hit) => hit.rule).join('、')}；本次写入已回滚`,
          ),
          { code: 'memory-secret-still-present' },
        );
      }
      db.exec('COMMIT');
      return { ok: true, block: persisted };
    } catch (error: unknown) {
      db.exec('ROLLBACK');
      const err = error as Error & { code?: string; current?: MemoryBlock | null };
      return {
        ok: false,
        code: err.code ?? 'memory-write-failed',
        error: err.message,
        ...(err.code === 'memory-version-conflict' ? { current: err.current ?? null } : {}),
      };
    }
  }

  function undo(blockId: string, actor: string, expectedVersion: number): MemoryUndoResult {
    const current = first(selectById, blockId);
    if (current === null) {
      return { ok: false, code: 'memory-block-missing', error: `找不到记忆块 ${blockId}` };
    }
    if (!Number.isInteger(expectedVersion)) {
      return { ok: false, code: 'memory-version-required', error: '撤销必须带当前版本号' };
    }
    if (current.version !== expectedVersion) {
      return {
        ok: false,
        code: 'memory-version-conflict',
        error: `记忆块版本对不上：传来 ${expectedVersion}，库里是 ${current.version}`,
        current,
      };
    }
    const rows = selectChanges.all(blockId) as unknown as ChangeRow[];
    if (rows.length === 0) {
      return { ok: false, code: 'memory-no-change', error: `记忆块 ${blockId} 没有可撤销的改动` };
    }
    const previous = rows[rows.length - 1]!;
    // 改动日志的 version 就是写入后的版本号；撤销后内容回到上一版，但版本继续单调加一，
    // 这样并发写仍必须拿最新 version，不会借撤销把版本绕回去。
    const restoredVersion = current.version + 1;
    const savedActor = actor === '' ? 'unknown' : actor;
    db.exec('BEGIN IMMEDIATE');
    try {
      const updated = rollbackBlock.run(
        previous.before_text,
        restoredVersion,
        now(),
        blockId,
        expectedVersion,
      );
      if (updated.changes !== 1) {
        throw Object.assign(new Error('记忆已被其他人改过，请先加载最新版'), {
          code: 'memory-version-conflict',
          current: first(selectById, blockId),
        });
      }
      const restored = first(selectById, blockId)!;
      const change: MemoryChange = {
        id: nextId(db, 'memory_changes', 'mc-'),
        blockId,
        version: restored.version,
        beforeText: previous.after_text,
        afterText: restored.content,
        actor: savedActor,
        createdAt: now(),
      };
      insertChange.run(
        change.id,
        change.blockId,
        change.version,
        change.beforeText,
        change.afterText,
        change.actor,
        change.createdAt,
      );
      const hits = dependencies.findSecrets(restored.content);
      if (hits.length > 0) {
        throw Object.assign(
          new Error(`撤销后的落盘文本还有密钥命中：${hits.map((hit) => hit.rule).join('、')}`),
          { code: 'memory-secret-still-present' },
        );
      }
      db.exec('COMMIT');
      return { ok: true, block: restored, change };
    } catch (error: unknown) {
      db.exec('ROLLBACK');
      const err = error as Error & { code?: string; current?: MemoryBlock | null };
      return {
        ok: false,
        code: err.code ?? 'memory-undo-failed',
        error: err.message,
        ...(err.code === 'memory-version-conflict' ? { current: err.current ?? null } : {}),
      };
    }
  }

  function remove(blockId: string, actor: string, expectedVersion: number): MemoryUndoResult {
    const row = selectById.get(blockId) as BlockRow | undefined;
    if (row?.deleted_at !== null) {
      return { ok: false, code: 'memory-block-missing', error: `找不到便签 ${blockId}` };
    }
    const current = toBlock(row);
    if (!Number.isInteger(expectedVersion)) {
      return { ok: false, code: 'memory-version-required', error: '删除必须带当前版本号' };
    }
    if (current.version !== expectedVersion) {
      return {
        ok: false,
        code: 'memory-version-conflict',
        error: `记忆块版本对不上：传来 ${expectedVersion}，库里是 ${current.version}`,
        current,
      };
    }
    const savedActor = actor === '' ? 'unknown' : actor;
    db.exec('BEGIN IMMEDIATE');
    try {
      const deletedAt = now();
      const updated = removeBlock.run(
        deletedAt,
        current.version + 1,
        now(),
        blockId,
        expectedVersion,
      );
      if (Number(updated.changes) !== 1) {
        throw Object.assign(new Error('便签已被其他人改过，请先加载最新版'), {
          code: 'memory-version-conflict',
          current: first(selectById, blockId),
        });
      }
      const deleted = first(selectById, blockId)!;
      const change: MemoryChange = {
        id: nextId(db, 'memory_changes', 'mc-'),
        blockId,
        version: deleted.version,
        beforeText: current.content,
        afterText: '',
        actor: savedActor,
        createdAt: now(),
      };
      insertChange.run(
        change.id,
        change.blockId,
        change.version,
        change.beforeText,
        change.afterText,
        change.actor,
        change.createdAt,
      );
      db.exec('COMMIT');
      return { ok: true, block: deleted, change };
    } catch (error: unknown) {
      db.exec('ROLLBACK');
      const err = error as Error & { code?: string; current?: MemoryBlock | null };
      return {
        ok: false,
        code: err.code ?? 'memory-delete-failed',
        error: err.message,
        ...(err.code === 'memory-version-conflict' ? { current: err.current ?? null } : {}),
      };
    }
  }

  function capacity(blockId: string): MemoryCapacity | null {
    const block = first(selectVisibleById, blockId);
    if (block === null) {
      return null;
    }
    const usedBytes = byteLength(block.content);
    const usedLines = countLines(block.content);
    return {
      blockId,
      usedBytes,
      usedLines,
      limitBytes: block.limitBytes,
      limitLines: block.limitLines,
      warn: usedBytes > block.limitBytes * WARN_RATIO || usedLines > block.limitLines * WARN_RATIO,
    };
  }

  return {
    list: () => (selectAll.all() as unknown as BlockRow[]).map(toBlock),
    listDeleted: () => (selectDeleted.all() as unknown as BlockRow[]).map(toBlock),
    get: (id) => first(selectVisibleById, id),
    read: (scope, groupId, memberId, label) => first(selectByKey, scope, groupId, memberId, label),
    storageGroupId,
    write,
    undo,
    remove,
    capacity,
    changes: (blockId) => (selectChanges.all(blockId) as unknown as ChangeRow[]).map(toChange),
    checkpoint: () => checkpointWal(db),
  };
}
