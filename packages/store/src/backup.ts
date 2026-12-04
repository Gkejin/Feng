import { mkdirSync, readdirSync, rmSync, statSync } from 'node:fs';
import { join } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';

/**
 * 库的整份备份（体检 C6 前半）：VACUUM INTO 直接导出一个独立的库文件，主库坏了还能拿它顶回去。
 * 导出的文件是重排过的库：WAL 里的内容并了进去，拿普通连接就能打开。
 * 备份、留几份、隔多久备一次都放在这里，接进基座是另外一件事。
 */

/** 备份文件名 settings-2026-12-04T10-00-00-123Z.db：时间戳放名字里，按名字排序就是按时间排序。 */
const BACKUP_NAME_PATTERN = /^settings-\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}Z\.db$/;

/** 隔多久备一次：一天。一天里反复重启也只会备第一份。 */
export const BACKUP_INTERVAL_MS = 24 * 60 * 60 * 1000;

/** 手上留几份：最新的一份坏了还能往前退两次。 */
export const DEFAULT_BACKUP_KEEP = 3;

export type BackupResult =
  { readonly ok: true; readonly path: string } | { readonly ok: false; readonly error: string };

/** 没到点就不备：path 为 null 表示最新的那份还不到一天。 */
export type MaybeBackupResult =
  | { readonly ok: true; readonly path: string | null }
  | { readonly ok: false; readonly error: string };

/**
 * 名字里的时间按 UTC 写：本地时间碰上夏令时回拨，同一个小时会出现两次，按名字排序就不再等于按时间排序，
 * 删旧份时可能删到刚备的那份。UTC 单调，不用管时区。
 */
function backupFileName(at: number): string {
  return 'settings-' + new Date(at).toISOString().replace(/:/g, '-').replace('.', '-') + '.db';
}

/** 错误的一句话：SQLite 的 code 比 message 更能说明是锁、盘满还是路径不对。 */
function errorSummary(error: unknown): string {
  if (error instanceof Error) {
    const code = (error as { code?: unknown }).code;
    return typeof code === 'string' ? code + ': ' + error.message : error.message;
  }
  return String(error);
}

/** 目录里的备份文件名，按名字排好（旧 → 新）；目录还没有就当作没有备份。 */
function backupNames(dir: string): string[] {
  let names: string[];
  try {
    names = readdirSync(dir);
  } catch {
    return [];
  }
  return names.filter((name) => BACKUP_NAME_PATTERN.test(name)).sort();
}

function limitOf(keep: number): number {
  return Number.isFinite(keep) ? Math.max(1, Math.trunc(keep)) : DEFAULT_BACKUP_KEEP;
}

/** 删到只剩 keep 份：按名字排序丢最旧的。删不掉的（被别的程序占着）报出来，不静默放过。 */
function pruneBackups(dir: string, keep: number): void {
  const names = backupNames(dir);
  for (const name of names.slice(0, Math.max(0, names.length - keep))) {
    rmSync(join(dir, name), { force: true });
  }
}

/**
 * 备一份：VACUUM INTO 写 settings-<日期时间>.db 到 dir，再删到只剩 keep 份。
 * 出什么错都回 { ok: false, error }，不抛：备份失败不该把正在跑的基座带下去。
 */
export function backupDatabase(
  db: DatabaseSync,
  dir: string,
  keep: number = DEFAULT_BACKUP_KEEP,
): BackupResult {
  try {
    mkdirSync(dir, { recursive: true });
    const target = join(dir, backupFileName(Date.now()));
    db.prepare('VACUUM INTO ?').run(target);
    pruneBackups(dir, limitOf(keep));
    return { ok: true, path: target };
  } catch (error: unknown) {
    return { ok: false, error: errorSummary(error) };
  }
}

/**
 * 到点才备：dir 里最新一份超过 24 小时才做新的，一天里反复开库只备第一份。
 * 判断用文件的修改时间而不是名字里的时间：备份文件被人复制、挪回来时名字不可信，修改时间才是它落盘的时刻。
 */
export function maybeBackup(
  db: DatabaseSync,
  dir: string,
  now: number = Date.now(),
  keep: number = DEFAULT_BACKUP_KEEP,
): MaybeBackupResult {
  try {
    const names = backupNames(dir);
    const newest = names[names.length - 1];
    if (newest !== undefined) {
      const stat = statSync(join(dir, newest));
      // 没到一天就不备（时钟被回拨时 mtime 会比 now 晚，同样当作刚备过）。
      if (now - stat.mtimeMs < BACKUP_INTERVAL_MS) {
        return { ok: true, path: null };
      }
    }
    return backupDatabase(db, dir, keep);
  } catch (error: unknown) {
    return { ok: false, error: errorSummary(error) };
  }
}
