import { mkdirSync, readdirSync, renameSync, rmSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

/**
 * 库的整份备份（体检 C6 前半）：VACUUM INTO 直接导出一个独立的库文件，主库坏了还能拿它顶回去。
 * 导出的文件是重排过的库：WAL 里的内容并了进去，拿普通连接就能打开。
 * 备份、留几份、隔多久备一次都放在这里，接进基座是另外一件事。
 */

/** 备份档位：每小时、每天、每周。传给出备份的函数决定隔多久才再备一份。 */
export type BackupSchedule = 'hourly' | 'daily' | 'weekly';

/** 三档各自的间隔（毫秒）：1 小时、1 天、1 周。 */
export const BACKUP_INTERVALS: Readonly<Record<BackupSchedule, number>> = {
  hourly: 60 * 60 * 1000,
  daily: 24 * 60 * 60 * 1000,
  weekly: 7 * 24 * 60 * 60 * 1000,
};

/** 默认档位：每周。没点档位的调用方按这一档走。 */
export const DEFAULT_BACKUP_SCHEDULE: BackupSchedule = 'weekly';

/** 备份文件名 settings-2026-12-04T10-00-00-123Z.db：时间戳放名字里，按名字排序就是按时间排序。 */
const BACKUP_NAME_PATTERN = /^settings-\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}Z\.db$/;

/** 备份文件名后面加这个后缀表示还没验过活，不是一份备份，也不参与轮转。 */
const TEMP_SUFFIX = '.tmp';

/** 默认档位（每周）的间隔：给老调用方一个不变的出口。 */
export const BACKUP_INTERVAL_MS = BACKUP_INTERVALS[DEFAULT_BACKUP_SCHEDULE];

/** 手上留几份：最新的一份坏了还能往前退两次。 */
export const DEFAULT_BACKUP_KEEP = 3;

export type BackupResult =
  | { readonly ok: true; readonly path: string; readonly schedule: BackupSchedule }
  | { readonly ok: false; readonly error: string };

/** 没到点就不备：path 为 null 表示最新的那份还没到档位间隔。 */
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
/**
 * 拿到连接背后的库文件路径：优先用调用方给的 .name，没有就问 SQLite 自己（PRAGMA database_list）。
 * 只用来另开连接做 VACUUM INTO，不在这条连接上读写；拿不到（内存库、替身）就返回 null 让调用方回退。
 */
function sourcePathOf(db: DatabaseSync): string | null {
  const named = (db as { name?: unknown }).name;
  if (typeof named === 'string' && named.length > 0) {
    return named;
  }
  try {
    const rows = db.prepare('PRAGMA database_list').all() as readonly {
      name?: unknown;
      file?: unknown;
    }[];
    const main = rows.find((row) => row.name === 'main');
    const file = main?.file;
    return typeof file === 'string' && file.length > 0 ? file : null;
  } catch {
    return null;
  }
}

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

/**
 * 上次进程崩在半途（VACUUM 或验活中间）留下的 .tmp：删掉。
 * 它们本来就不匹配备份名、不算份数；删不掉（被别的程序占着）也不耽误这次备份，下次再试。
 */
function clearStaleTemps(dir: string): void {
  let names: string[];
  try {
    names = readdirSync(dir);
  } catch {
    return;
  }
  for (const name of names) {
    if (!name.endsWith(TEMP_SUFFIX)) {
      continue;
    }
    if (!BACKUP_NAME_PATTERN.test(name.slice(0, -TEMP_SUFFIX.length))) {
      continue;
    }
    try {
      rmSync(join(dir, name), { force: true });
    } catch {
      // 占着就留着，不是正式备份，不影响轮转。
    }
  }
}

/**
 * 验活：拿只读连接打开刚导出的文件跑 PRAGMA quick_check(1)，返回 null 表示结果 ok。
 * 文件根本不是库、读不动时把 SQLite 的报错带回来，同样当作没通过。
 * 只读打开：验的时候不会顺手改到这份备份。
 */
function quickCheckFailure(path: string): string | null {
  let check: DatabaseSync | undefined;
  try {
    check = new DatabaseSync(path, { readOnly: true });
    const row = check.prepare('PRAGMA quick_check(1)').get() as Record<string, unknown> | undefined;
    const verdict: unknown = row === undefined ? undefined : Object.values(row)[0];
    if (verdict === 'ok') {
      return null;
    }
    // 不过时第一列是问题描述；quick_check(1) 只报第一条，够说明这份备份不能用。
    return typeof verdict === 'string'
      ? verdict
      : 'quick_check 结果异常：' + JSON.stringify(verdict ?? null);
  } catch (error: unknown) {
    return errorSummary(error);
  } finally {
    check?.close();
  }
}

/** 删到只剩 keep 份：按名字排序丢最旧的。删不掉的（被别的程序占着）报出来，不静默放过。 */
function pruneBackups(dir: string, keep: number): void {
  const names = backupNames(dir);
  for (const name of names.slice(0, Math.max(0, names.length - keep))) {
    rmSync(join(dir, name), { force: true });
  }
}

/**
 * 备一份：VACUUM INTO 先写 settings-<日期时间>.db.tmp，验活通过才改名成正式备份，再删到只剩 keep 份。
 * 落盘前先验活：直接写正式名字的话，导出的库坏了就会顶着「最新备份」的名字留下来，
 * 还会按份数把好备份轮转掉。验不过就删掉 .tmp、一份旧备份都不动，把原因回给调用方。
 * 出什么错都回 { ok: false, error }，不抛：备份失败不该把正在跑的基座带下去。
 */
export function backupDatabase(
  db: DatabaseSync,
  dir: string,
  keep: number = DEFAULT_BACKUP_KEEP,
  schedule: BackupSchedule = DEFAULT_BACKUP_SCHEDULE,
): BackupResult {
  let temp: string | undefined;
  try {
    mkdirSync(dir, { recursive: true });
    // 上次崩在半途留下的 .tmp 先清掉，别越积越多。
    clearStaleTemps(dir);
    const target = join(dir, backupFileName(Date.now()));
    temp = target + TEMP_SUFFIX;
    rmSync(temp, { force: true });
    // VACUUM INTO 的目标盘错（盘满、只读、路径不可写）不能落到调用方那条连接上：
    // 那条连接带着停写守卫，一碰盘错就 trip()、之后整库拒写。另开一条裸连接导出，用完就关。
    const sourcePath = sourcePathOf(db);
    if (sourcePath === null) {
      db.prepare('VACUUM INTO ?').run(temp);
    } else {
      const source = new DatabaseSync(sourcePath);
      try {
        source.prepare('VACUUM INTO ?').run(temp);
      } finally {
        source.close();
      }
    }
    const broken = quickCheckFailure(temp);
    if (broken !== null) {
      rmSync(temp, { force: true });
      return { ok: false, error: '备份没通过 quick_check，已丢弃：' + broken };
    }
    renameSync(temp, target);
    pruneBackups(dir, limitOf(keep));
    return { ok: true, path: target, schedule };
  } catch (error: unknown) {
    if (temp !== undefined) {
      try {
        rmSync(temp, { force: true });
      } catch {
        // 删不掉就留给下次备份前的清理。
      }
    }
    return { ok: false, error: errorSummary(error) };
  }
}

/**
 * 到点才备：dir 里最新一份比所选档位的间隔还新就不做，反复开库只备第一份。
 * 判断用文件的修改时间而不是名字里的时间：备份文件被人复制、挪回来时名字不可信，修改时间才是它落盘的时刻。
 */
export function maybeBackup(
  db: DatabaseSync,
  dir: string,
  now: number = Date.now(),
  keep: number = DEFAULT_BACKUP_KEEP,
  schedule: BackupSchedule = DEFAULT_BACKUP_SCHEDULE,
): MaybeBackupResult {
  try {
    const names = backupNames(dir);
    const newest = names[names.length - 1];
    if (newest !== undefined) {
      const stat = statSync(join(dir, newest));
      // 没到档位间隔就不备（时钟被回拨时 mtime 会比 now 晚，同样当作刚备过）。
      if (now - stat.mtimeMs < BACKUP_INTERVALS[schedule]) {
        return { ok: true, path: null };
      }
    }
    return backupDatabase(db, dir, keep, schedule);
  } catch (error: unknown) {
    return { ok: false, error: errorSummary(error) };
  }
}
