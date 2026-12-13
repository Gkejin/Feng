import { copyFileSync, existsSync, readdirSync, renameSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

/**
 * 坏库自动恢复：主库打不开时从备份目录倒着找一份验过 quick_check 的备份顶回去。
 * 坏库不直接删：连 WAL 一起改名留档，真出事还能人工翻回来。
 */

/** 和 backup.ts 同一份命名规范：settings-<UTC 时间戳>.db。 */
const BACKUP_NAME_PATTERN = /^settings-\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}Z\.db$/;

/** 恢复结果：哪份备份顶了上来、什么时候恢复的。 */
export interface RestoreResult {
  readonly restoredFrom: string;
  readonly at: number;
}

/** 备份目录里所有正式备份的完整路径，按名字（UTC 时间戳）倒序：最新在前。 */
export function listBackups(dir: string): string[] {
  let names: string[];
  try {
    names = readdirSync(dir);
  } catch {
    return [];
  }
  return names
    .filter((name) => BACKUP_NAME_PATTERN.test(name))
    .sort((left, right) => right.localeCompare(left))
    .map((name) => join(dir, name));
}

/** 只读打开跑 quick_check(1)：不过、读不动都当作这份不能用。 */
function isGoodBackup(path: string): boolean {
  let check: DatabaseSync | undefined;
  try {
    check = new DatabaseSync(path, { readOnly: true });
    const row = check.prepare('PRAGMA quick_check(1)').get() as Record<string, unknown> | undefined;
    const verdict = row === undefined ? undefined : Object.values(row)[0];
    return verdict === 'ok';
  } catch {
    return false;
  } finally {
    check?.close();
  }
}

/** 从最新一份往回找，第一份通过 quick_check 的就是能用的；一份都没有回 null。 */
export function pickLatestGood(dir: string): string | null {
  for (const path of listBackups(dir)) {
    if (isGoodBackup(path)) {
      return path;
    }
  }
  return null;
}

/** 留档名里的时间戳：和备份文件同一套 UTC 写法，不带冒号，Windows 文件名能用。 */
function stamp(at: number): string {
  return new Date(at).toISOString().replace(/:/g, '-').replace('.', '-');
}

/**
 * 拿好备份顶回坏库：坏的 db 和 -wal 连同同一时间戳改名留档，-shm 直接删，再把备份复制成 db。
 * 先确认备份存在再动坏库；留档和替换之间不做事务，任何一步失败都把错抛给调用方。
 */
export function restoreFromBackup(dbPath: string, backupPath: string): RestoreResult {
  if (!existsSync(backupPath)) {
    throw new Error(`备份不存在：${backupPath}`);
  }
  const at = Date.now();
  const suffix = '.损坏-' + stamp(at);
  const wal = dbPath + '-wal';
  const shm = dbPath + '-shm';
  if (existsSync(dbPath)) {
    renameSync(dbPath, dbPath + suffix);
  }
  if (existsSync(wal)) {
    // 和留档的 db 共用时间戳，-wal 后缀让这一对仍能被 SQLite 当成一个库打开。
    renameSync(wal, dbPath + suffix + '-wal');
  }
  if (existsSync(shm)) {
    rmSync(shm, { force: true });
  }
  copyFileSync(backupPath, dbPath);
  return { restoredFrom: backupPath, at };
}
