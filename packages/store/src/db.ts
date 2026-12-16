import { readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { AppError } from '@feng/contracts';
import { auditRowHash } from '../audit-chain.cjs';
import { pickLatestGood, restoreFromBackup, type RestoreResult } from './restore';
import { createWriteGuard, type DiskFault } from './write-guard';

export interface Store {
  readonly db: DatabaseSync;
  readonly path: string;
  /** 这次开库是否从备份恢复过：没恢复为 null，恢复了带备份路径和时刻。 */
  readonly restoreResult?: RestoreResult | null;
  close(): void;
}

/** 一次 WAL 检查点的结果：busy 为真时有别的连接正在读写，日志没能全部并回。 */
export interface WalCheckpointResult {
  readonly ok: boolean;
  readonly busy: boolean;
  /** 日志里的页数；-1 表示这个库不是 WAL 模式。 */
  readonly logFrames: number;
  /** 这次并回数据库文件的页数。 */
  readonly checkpointedFrames: number;
  readonly error?: string;
}

/**
 * 把 WAL 日志并回数据库文件并截短日志（走查 104：数据仓库提交前做一次，库文件本身就是最新的）。
 * 别的进程正占着库时 SQLite 回 busy，不抛错：调用方照旧提交，库文件停在上一个完整的时刻。
 */
export function checkpointWal(db: DatabaseSync): WalCheckpointResult {
  try {
    const row = db.prepare('PRAGMA wal_checkpoint(TRUNCATE)').get() as
      { busy?: number; log?: number; checkpointed?: number } | undefined;
    const busy = Number(row?.busy ?? 0) !== 0;
    return {
      ok: !busy,
      busy,
      logFrames: Number(row?.log ?? -1),
      checkpointedFrames: Number(row?.checkpointed ?? -1),
    };
  } catch (error) {
    return {
      ok: false,
      busy: false,
      logFrames: -1,
      checkpointedFrames: -1,
      error: error instanceof Error ? error.message : String(error),
    };
  }
}

export interface OpenStoreOptions {
  /** 数据盘读写出错、停下写入时调一次；基座拿它告诉壳出横幅。 */
  readonly onDiskFault?: (fault: DiskFault) => void;
  /** 备份目录：默认是库文件旁边的「备份」子目录。 */
  readonly backupDir?: string;
  /** 自动从备份恢复成功时调一次，给基座记日志用。 */
  readonly onRestored?: (result: RestoreResult) => void;
}

interface Migration {
  readonly version: number;
  readonly name: string;
  readonly sql: string;
}

const MIGRATION_PATTERN = /^(\d+)-[\w-]*\.sql$/;
const BUSY_TIMEOUT_MS = 5000;

function defaultMigrationsDir(): string {
  return join(__dirname, 'migrations');
}

function pragmaValue(db: DatabaseSync, pragma: string): string {
  const row = db.prepare(`PRAGMA ${pragma}`).get() as Record<string, unknown> | undefined;
  if (row === undefined) {
    return '';
  }
  const value = Object.values(row)[0];
  if (typeof value === 'string') {
    return value;
  }
  if (typeof value === 'number' || typeof value === 'bigint') {
    return value.toString();
  }
  return '';
}

/**
 * M13 安全补项 1：007 迁移要在 SQL 里给旧审计记录补算哈希，而 SQLite 没有内置 SHA-256，
 * 纯 SQL 算不出来，所以每条连接开库时注册一个 SQL 函数，转手调用同一份算法实现
 * （../audit-chain.cjs，与写入路径、audit:verify/audit:export 共用）。
 * 这个函数只给迁移用；审计写入仍然只走 apps/base/src/audit.ts 的 append()。
 */
function registerAuditHash(db: DatabaseSync): void {
  const text = (args: readonly unknown[], index: number): string => {
    const value = args[index];
    if (typeof value === 'string') {
      return value;
    }
    if (typeof value === 'number' || typeof value === 'bigint') {
      return value.toString();
    }
    return '';
  };
  // 参数个数由 SQL 决定（8 个），所以要 varargs，否则会按函数 length 注册成 0 参函数。
  db.function(
    'audit_row_hash',
    { deterministic: true, varargs: true },
    (...args: unknown[]): string =>
      auditRowHash({
        prevHash: text(args, 0),
        id: Number(args[1]),
        createdAt: Number(args[2]),
        taskId: text(args, 3),
        approvalId: text(args, 4),
        kind: text(args, 5),
        actor: text(args, 6),
        payload: text(args, 7),
      }),
  );
}

// 切 WAL 要独占锁，而 busy_timeout 对这个 PRAGMA 不生效：别的进程占着库时会立刻 SQLITE_BUSY。
// 等一会儿重试到超时，三个进程同一秒开库就能依次切过去。
function switchToWal(db: DatabaseSync): void {
  const deadline = Date.now() + BUSY_TIMEOUT_MS;
  const pause = new Int32Array(new SharedArrayBuffer(4));
  for (;;) {
    if (pragmaValue(db, 'journal_mode').toLowerCase() === 'wal') {
      return;
    }
    try {
      db.exec('PRAGMA journal_mode = WAL;');
      return;
    } catch (error: unknown) {
      if (Date.now() >= deadline) {
        throw error;
      }
      Atomics.wait(pause, 0, 0, 10);
    }
  }
}

function applyPragmas(db: DatabaseSync): void {
  // 切 journal_mode 要拿锁，必须排在 busy_timeout 后面：否则另一个进程正占着库时，
  // 这个 PRAGMA 不等锁直接报 database is locked，三个会话同一秒开库就撞上。
  db.exec(`PRAGMA busy_timeout = ${BUSY_TIMEOUT_MS};`);
  // 已经是 WAL 就不用再切：省掉一次不必要的独占锁，也避免开库时的锁竞争。
  switchToWal(db);
  db.exec('PRAGMA synchronous = FULL;');
  db.exec('PRAGMA foreign_keys = ON;');
  if (pragmaValue(db, 'foreign_keys') !== '1') {
    throw new AppError('store-pragma-failed', '数据库没能打开外键约束');
  }
}

function readMigrations(dir: string): Migration[] {
  let names: string[];
  try {
    names = readdirSync(dir);
  } catch (error: unknown) {
    throw new AppError('store-migrations-missing', `找不到迁移目录：${dir}`, error);
  }
  const migrations: Migration[] = [];
  for (const name of names) {
    const match = MIGRATION_PATTERN.exec(name);
    if (match === null) {
      continue;
    }
    migrations.push({
      version: Number(match[1]),
      name,
      sql: readFileSync(join(dir, name), 'utf8'),
    });
  }
  return migrations.sort((left, right) => left.version - right.version);
}

/** 迁移目录里最新一份迁移的编号：跑完迁移，库的 user_version 就是它。测试拿它核对，不在各处写死编号。 */
export function latestMigrationVersion(migrationsDir: string = defaultMigrationsDir()): number {
  return readMigrations(migrationsDir).reduce(
    (latest, migration) => Math.max(latest, migration.version),
    0,
  );
}

/** 底层错误的一句话：SQLite 的 code 比 message 更能说明是锁、语法还是磁盘问题。 */
function errorSummary(error: unknown): string {
  if (error instanceof Error) {
    const code = (error as { code?: unknown }).code;
    return typeof code === 'string' ? `${code}: ${error.message}` : error.message;
  }
  return String(error);
}

function migrationFailure(migration: Migration, error: unknown): AppError {
  return new AppError(
    'store-migration-failed',
    `迁移脚本执行失败：${migration.name}（${errorSummary(error)}）`,
    error,
  );
}

function runMigrations(db: DatabaseSync, dir: string): void {
  const current = Number(pragmaValue(db, 'user_version') || '0');
  const deadline = Date.now() + BUSY_TIMEOUT_MS;
  const pause = new Int32Array(new SharedArrayBuffer(4));
  for (const migration of readMigrations(dir)) {
    if (migration.version <= current) {
      continue;
    }
    for (;;) {
      try {
        // node:sqlite 没有 better-sqlite3 的 .transaction()，事务边界只能手写。
        db.exec('BEGIN IMMEDIATE');
        // 拿到写锁后再读一次版本：另一个实例可能在这期间已经执行并提交了同一份迁移。
        // 只按循环外读到的版本判断，会让第二者重复执行 007，撞上 duplicate column name。
        const lockedCurrent = Number(pragmaValue(db, 'user_version') || '0');
        if (migration.version <= lockedCurrent) {
          db.exec('COMMIT');
          break;
        }
        db.exec(migration.sql);
        db.exec(`PRAGMA user_version = ${migration.version}`);
        db.exec('COMMIT');
        break;
      } catch (error: unknown) {
        try {
          db.exec('ROLLBACK');
        } catch {
          // 事务可能已经被 SQLite 自己回滚。
        }
        // 多个进程同一瞬间第一次开库时，显式 BEGIN IMMEDIATE 可能在写锁切换间隙立刻碰到 SQLITE_BUSY；
        // 在总等待时限内短暂停顿后重试，避免把正常建表并发误报成迁移失败。
        if (isLockError(error) && Date.now() < deadline) {
          Atomics.wait(pause, 0, 0, 10);
          continue;
        }
        throw migrationFailure(migration, error);
      }
    }
  }
}

/** 锁竞争不是库坏了，别拿备份去顶还在被别的进程写的库。 */
function isLockError(error: unknown): boolean {
  if (error instanceof Error) {
    const code = (error as { code?: unknown }).code;
    if (typeof code === 'string' && /SQLITE_BUSY|SQLITE_LOCKED/.test(code)) {
      return true;
    }
    return /locked|busy/i.test(error.message);
  }
  return false;
}

/**
 * 只有明确表示库损坏/非法文件的错才准拿备份顶回去：迁移目录、PRAGMA、参数这类错
 * 说明调用或环境有问题，换一份旧库只会把好库改名、把旧数据盖上来。
 * 顺着 cause 链找一层，migrationFailure 等包装错里的 SQLite 根因才不会被漏掉。
 */
function isCorruptionError(error: unknown): boolean {
  const seen = new Set<unknown>();
  let current = error;
  for (let depth = 0; depth < 8 && current !== undefined && current !== null; depth += 1) {
    if (seen.has(current)) {
      break;
    }
    seen.add(current);
    if (current instanceof Error) {
      const code = (current as { code?: unknown }).code;
      const message = current.message;
      if (
        (typeof code === 'string' &&
          /SQLITE_CORRUPT(?:_VTAB)?|SQLITE_NOTADB|store-integrity-failed/i.test(code)) ||
        /database disk image is malformed|file is not a database|malformed|not a database|store-integrity-failed|数据库没通过 quick_check/i.test(
          message,
        )
      ) {
        return true;
      }
      const cause = (current as { cause?: unknown }).cause;
      if (cause instanceof Error) {
        current = cause;
        continue;
      }
      if (
        typeof cause === 'string' &&
        /SQLITE_CORRUPT|SQLITE_NOTADB|malformed|not a database/i.test(cause)
      ) {
        return true;
      }
      break;
    }
    if (typeof current === 'string') {
      return /SQLITE_CORRUPT|SQLITE_NOTADB|malformed|not a database|store-integrity-failed/i.test(
        current,
      );
    }
    const code = (current as { code?: unknown }).code;
    if (
      typeof code === 'string' &&
      /SQLITE_CORRUPT(?:_VTAB)?|SQLITE_NOTADB|store-integrity-failed/i.test(code)
    ) {
      return true;
    }
    break;
  }
  return false;
}

/** 别的进程正跑迁移改表结构时，这条 PRAGMA 里的语句要中途重新准备，SQLite 报 SQLITE_SCHEMA 且不自己重试。 */
function isSchemaChangedError(error: unknown): boolean {
  if (!(error instanceof Error)) {
    return false;
  }
  if ((error as { errcode?: unknown }).errcode === 17) {
    return true;
  }
  return /schema has changed|SQLITE_SCHEMA/i.test(error.message);
}

/** 开库前先体检：坏库上切 WAL、跑迁移只会让损坏扩散。 */
function assertQuickCheck(db: DatabaseSync, path: string): void {
  const deadline = Date.now() + BUSY_TIMEOUT_MS;
  const pause = new Int32Array(new SharedArrayBuffer(4));
  let row: Record<string, unknown> | undefined;
  for (;;) {
    try {
      row = db.prepare('PRAGMA quick_check(1)').get();
      break;
    } catch (error: unknown) {
      if (isLockError(error)) {
        throw error;
      }
      // 别的进程正跑迁移（改表结构）时，这条 PRAGMA 中途要重新准备，SQLite 报
      // SQLITE_SCHEMA「database schema has changed」且不会自己重试：等它改完再查一次。
      if (isSchemaChangedError(error) && Date.now() < deadline) {
        Atomics.wait(pause, 0, 0, 10);
        continue;
      }
      throw new Error(`数据库没通过 quick_check：${path}`, { cause: error });
    }
  }
  const verdict = row === undefined ? undefined : Object.values(row)[0];
  if (verdict !== 'ok') {
    throw new Error(
      `数据库没通过 quick_check：${path}${typeof verdict === 'string' ? '（' + verdict + '）' : ''}`,
    );
  }
}

/**
 * 主库文件丢了或空了：SQLite 会把这两种情况当新库建出来，跑完迁移「成功」，
 * 但设置全退回出厂默认。开库前先认出来，有好备份就顶回去。返回原因，正常库返回 null。
 */
function missingOrEmptyReason(path: string): string | null {
  let size: number;
  try {
    size = statSync(path).size;
  } catch (error: unknown) {
    // 文件不存在正是要恢复的情形；别的 stat 错（没权限等）交给开库流程去报。
    if (error instanceof Error && (error as { code?: unknown }).code === 'ENOENT') {
      return '主库文件不存在';
    }
    return null;
  }
  return size === 0 ? '主库文件是空的（0 字节）' : null;
}

interface OpenAttempt {
  readonly db?: DatabaseSync;
  readonly error?: unknown;
}

/** 一次完整的开库：体检、注册审计哈希函数、切 WAL、跑迁移；失败时关掉连接把错带回去。 */
function openAndMigrate(path: string, migrationsDir: string): OpenAttempt {
  let db: DatabaseSync;
  try {
    db = new DatabaseSync(path);
  } catch (error: unknown) {
    return { error };
  }
  try {
    // quick_check 是这条连接第一次读库，同样要等锁：别的进程正切 WAL 或跑迁移拿独占锁时，
    // 不设 busy_timeout 这一读等 0 毫秒就报 database is locked。所以排在体检前面先设好，
    // applyPragmas 里那行留着给后面的 PRAGMA 用。
    db.exec(`PRAGMA busy_timeout = ${BUSY_TIMEOUT_MS};`);
    assertQuickCheck(db, path);
    registerAuditHash(db);
    applyPragmas(db);
    runMigrations(db, migrationsDir);
    return { db };
  } catch (error: unknown) {
    db.close();
    return { error };
  }
}

export function openStore(
  path: string,
  migrationsDir: string = defaultMigrationsDir(),
  options: OpenStoreOptions = {},
): Store {
  const backupDir = options.backupDir ?? join(dirname(path), '备份');
  let restoreResult: RestoreResult | null = null;

  // 主库丢了或空了时 SQLite 会当新库建出来：开库前先拿好备份顶回去，别静默退回出厂默认。
  // 第一次启动（没有备份）照旧建新库。
  const reason = missingOrEmptyReason(path);
  if (reason !== null) {
    const good = pickLatestGood(backupDir);
    if (good !== null) {
      try {
        restoreResult = restoreFromBackup(path, good);
        console.warn(`[store] ${reason}，开库前已从备份恢复：${restoreResult.restoredFrom}`);
        options.onRestored?.(restoreResult);
      } catch {
        // 恢复没成：照旧往下开，由开库流程决定是报错还是建新库。
        restoreResult = null;
      }
    }
  }

  let attempt = openAndMigrate(path, migrationsDir);

  // 只有体检不过、SQLITE_CORRUPT 这类明确是坏库的错才找好备份顶回去，再开一次。
  // 迁移目录、PRAGMA、参数错误都原样抛，不能把好库改名留档、拿旧备份盖上来。
  // 锁竞争不算坏库，别在别的进程正写着的时候换库。
  // 开库前已经恢复过就不重复恢复，免得把刚顶回来的库又留档一遍。
  if (
    attempt.db === undefined &&
    restoreResult === null &&
    isCorruptionError(attempt.error) &&
    !isLockError(attempt.error)
  ) {
    const good = pickLatestGood(backupDir);
    if (good !== null) {
      try {
        restoreResult = restoreFromBackup(path, good);
        options.onRestored?.(restoreResult);
        attempt = openAndMigrate(path, migrationsDir);
      } catch {
        // 恢复没成：保留第一次开库的错，别拿恢复的错盖掉真正的病因。
        restoreResult = null;
      }
    }
  }

  if (attempt.db === undefined) {
    throw attempt.error;
  }
  const db = attempt.db;
  // 开库和迁移阶段的错照常抛给调用方；开好以后的读写才过停写守卫。
  const guard = createWriteGuard(
    options.onDiskFault === undefined ? {} : { onFault: options.onDiskFault },
  );
  return {
    db: guard.wrap(db),
    path,
    restoreResult,
    close: () => {
      db.close();
    },
  };
}
