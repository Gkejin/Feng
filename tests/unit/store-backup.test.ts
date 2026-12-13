import { existsSync, mkdtempSync, readdirSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it } from 'vitest';
import {
  BACKUP_INTERVALS,
  BACKUP_INTERVAL_MS,
  backupDatabase,
  maybeBackup,
  type BackupSchedule,
} from '@feng/store';

const temporaryDirs: string[] = [];

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'store-backup-test-'));
  temporaryDirs.push(dir);
  return dir;
}

function backupFiles(dir: string): string[] {
  return readdirSync(dir)
    .filter((name) => /^settings-\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}Z\.db$/.test(name))
    .sort();
}

/** 开一个不带迁移的空库，写几行当数据。备份函数只认连接，不认表结构。 */
function openFilledDb(path: string, rows: number): DatabaseSync {
  const db = new DatabaseSync(path);
  db.exec('CREATE TABLE notes(id INTEGER PRIMARY KEY, body TEXT)');
  const insert = db.prepare('INSERT INTO notes(body) VALUES(?)');
  for (let index = 0; index < rows; index += 1) {
    insert.run('第' + index + '行');
  }
  return db;
}

/** 半途留下的 .tmp：正经备份名后面挂 .tmp。 */
function tempFiles(dir: string): string[] {
  return readdirSync(dir)
    .filter((name) => name.endsWith('.tmp'))
    .sort();
}

/** 替身连接：VACUUM INTO 时往目标写一段不是库的字节，模拟导出的库坏了。 */
function brokenVacuumDb(): DatabaseSync {
  return {
    prepare: () => ({
      run: (path: string) => {
        writeFileSync(path, '这不是一个 SQLite 库');
      },
    }),
  } as unknown as DatabaseSync;
}

function rowCount(db: DatabaseSync): number {
  const row = db.prepare('SELECT count(*) AS count FROM notes').get() as { count: number };
  return Number(row.count);
}

afterEach(() => {
  for (const dir of temporaryDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe('backupDatabase', () => {
  it('备出来的新文件能开，行数和主库一样', () => {
    const dir = tempDir();
    const dirBackup = join(dir, '备份');
    const db = openFilledDb(join(dir, 'settings.db'), 3);
    try {
      const result = backupDatabase(db, dirBackup);
      expect(result.ok).toBe(true);
      if (!result.ok) {
        return;
      }
      expect(existsSync(result.path)).toBe(true);
      expect(result.path).toMatch(/settings-\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}Z\.db$/);
      const restored = new DatabaseSync(result.path);
      try {
        expect(rowCount(restored)).toBe(3);
        expect(restored.prepare('SELECT body FROM notes ORDER BY id LIMIT 1').get()).toEqual({
          body: '第0行',
        });
      } finally {
        restored.close();
      }
    } finally {
      db.close();
    }
  });

  it('连备 5 次只留最近 3 份', async () => {
    const dir = tempDir();
    const db = openFilledDb(join(dir, 'settings.db'), 1);
    try {
      const written: string[] = [];
      for (let index = 0; index < 5; index += 1) {
        const result = backupDatabase(db, dir);
        expect(result.ok).toBe(true);
        if (result.ok) {
          written.push(result.path.slice(dir.length + 1));
        }
        // 名字里的时间精确到毫秒：隔开 5 毫秒，5 份才是 5 个不同的名字。
        await new Promise((resolve) => setTimeout(resolve, 5));
      }
      const kept = backupFiles(dir);
      expect(kept).toEqual(written.slice(2));
      expect(kept).toHaveLength(3);
    } finally {
      db.close();
    }
  });

  it('备份目录不存在时自己建出来', () => {
    const dir = tempDir();
    const dirBackup = join(dir, '还没有', '这一层');
    const db = openFilledDb(join(dir, 'settings.db'), 1);
    try {
      expect(existsSync(dirBackup)).toBe(false);
      const result = backupDatabase(db, dirBackup);
      expect(result.ok).toBe(true);
      expect(existsSync(dirBackup)).toBe(true);
      expect(backupFiles(dirBackup)).toHaveLength(1);
    } finally {
      db.close();
    }
  });

  it('备完之后目录里不留 .tmp', () => {
    const dir = tempDir();
    const db = openFilledDb(join(dir, 'settings.db'), 2);
    try {
      const result = backupDatabase(db, dir);
      expect(result.ok).toBe(true);
      expect(tempFiles(dir)).toEqual([]);
      expect(backupFiles(dir)).toHaveLength(1);
    } finally {
      db.close();
    }
  });

  it('导出的库 quick_check 不过就丢掉，旧备份一份不少', async () => {
    const dir = tempDir();
    const db = openFilledDb(join(dir, 'settings.db'), 1);
    try {
      const good = backupDatabase(db, dir);
      expect(good.ok).toBe(true);
      const before = backupFiles(dir);
      expect(before).toHaveLength(1);
      // 名字精确到毫秒：隔开 5 毫秒，失败那次的 .tmp 不会和上一份同名。
      await new Promise((resolve) => setTimeout(resolve, 5));

      const result = backupDatabase(brokenVacuumDb(), dir);
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.error.length).toBeGreaterThan(0);
      }
      // 坏的不顶掉好的：旧备份一份不少、还能打开，半截的 .tmp 也不留。
      expect(backupFiles(dir)).toEqual(before);
      expect(tempFiles(dir)).toEqual([]);
      const restored = new DatabaseSync(join(dir, before[0] ?? ''));
      try {
        expect(rowCount(restored)).toBe(1);
      } finally {
        restored.close();
      }
    } finally {
      db.close();
    }
  });

  it('上次崩在半途留下的 .tmp 下次备份时清掉', () => {
    const dir = tempDir();
    const db = openFilledDb(join(dir, 'settings.db'), 1);
    try {
      const stale = join(dir, 'settings-2026-12-04T10-00-00-000Z.db.tmp');
      writeFileSync(stale, '半截的备份');
      expect(existsSync(stale)).toBe(true);

      const result = backupDatabase(db, dir);
      expect(result.ok).toBe(true);
      expect(existsSync(stale)).toBe(false);
      expect(tempFiles(dir)).toEqual([]);
      expect(backupFiles(dir)).toHaveLength(1);
    } finally {
      db.close();
    }
  });

  it('连接已经关掉时报错而不是抛出去', () => {
    const dir = tempDir();
    const db = openFilledDb(join(dir, 'settings.db'), 1);
    db.close();
    const result = backupDatabase(db, join(dir, '备份'));
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.length).toBeGreaterThan(0);
    }
  });
});

describe('maybeBackup', () => {
  it('最新一份不到 24 小时就不备', () => {
    const dir = tempDir();
    const db = openFilledDb(join(dir, 'settings.db'), 1);
    try {
      const first = backupDatabase(db, dir);
      expect(first.ok).toBe(true);
      const result = maybeBackup(db, dir, Date.now());
      expect(result).toEqual({ ok: true, path: null });
      expect(backupFiles(dir)).toHaveLength(1);
    } finally {
      db.close();
    }
  });

  it('最新一份超过 24 小时就再备一份', () => {
    const dir = tempDir();
    const db = openFilledDb(join(dir, 'settings.db'), 1);
    try {
      const first = backupDatabase(db, dir);
      expect(first.ok).toBe(true);
      if (!first.ok) {
        return;
      }
      const old = new Date(Date.now() - BACKUP_INTERVAL_MS - 60_000);
      utimesSync(first.path, old, old);
      const result = maybeBackup(db, dir, Date.now());
      expect(result.ok).toBe(true);
      if (result.ok) {
        expect(result.path).not.toBeNull();
      }
      expect(backupFiles(dir)).toHaveLength(2);
    } finally {
      db.close();
    }
  });

  it('目录里还没有备份就备一份', () => {
    const dir = tempDir();
    const db = openFilledDb(join(dir, 'settings.db'), 2);
    try {
      const result = maybeBackup(db, join(dir, '备份'), Date.now());
      expect(result.ok).toBe(true);
      expect(backupFiles(join(dir, '备份'))).toHaveLength(1);
    } finally {
      db.close();
    }
  });
});

describe('备份档位', () => {
  it('三档间隔正好是 1 小时、1 天、1 周', () => {
    expect(BACKUP_INTERVALS.hourly).toBe(3_600_000);
    expect(BACKUP_INTERVALS.daily).toBe(86_400_000);
    expect(BACKUP_INTERVALS.weekly).toBe(604_800_000);
    expect(BACKUP_INTERVAL_MS).toBe(BACKUP_INTERVALS.weekly);
  });

  it('每一档都是没到间隔不备、过了间隔才备', () => {
    const tiers: BackupSchedule[] = ['hourly', 'daily', 'weekly'];
    for (const tier of tiers) {
      const dir = tempDir();
      const db = openFilledDb(join(dir, 'settings.db'), 1);
      try {
        const first = backupDatabase(db, dir);
        expect(first.ok).toBe(true);
        if (!first.ok) {
          return;
        }
        const interval = BACKUP_INTERVALS[tier];
        const early = new Date(Date.now() - interval + 60_000);
        utimesSync(first.path, early, early);
        expect(maybeBackup(db, dir, Date.now(), 3, tier)).toEqual({ ok: true, path: null });
        expect(backupFiles(dir)).toHaveLength(1);

        const late = new Date(Date.now() - interval - 60_000);
        utimesSync(first.path, late, late);
        const result = maybeBackup(db, dir, Date.now(), 3, tier);
        expect(result.ok).toBe(true);
        if (result.ok) {
          expect(result.path).not.toBeNull();
        }
        expect(backupFiles(dir)).toHaveLength(2);
      } finally {
        db.close();
      }
    }
  });

  it('没点档位时按默认的 weekly 走', () => {
    const dir = tempDir();
    const db = openFilledDb(join(dir, 'settings.db'), 1);
    try {
      const first = backupDatabase(db, dir);
      expect(first.ok).toBe(true);
      if (!first.ok) {
        return;
      }
      // 两天：按老的一天一备会再备一份，按默认每周则不会。
      const twoDaysAgo = new Date(Date.now() - 2 * BACKUP_INTERVALS.daily);
      utimesSync(first.path, twoDaysAgo, twoDaysAgo);
      expect(maybeBackup(db, dir, Date.now())).toEqual({ ok: true, path: null });
      expect(backupFiles(dir)).toHaveLength(1);
    } finally {
      db.close();
    }
  });
});
