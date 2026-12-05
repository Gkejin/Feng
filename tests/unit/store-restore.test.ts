import { existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import {
  backupDatabase,
  listBackups,
  openStore,
  pickLatestGood,
  restoreFromBackup,
  type RestoreResult,
} from '@feng/store';

const migrationsDir = fileURLToPath(new URL('../../packages/store/migrations', import.meta.url));
const temporaryDirs: string[] = [];

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'store-restore-test-'));
  temporaryDirs.push(dir);
  return dir;
}

function dbPath(dir: string): string {
  return join(dir, 'settings.db');
}

function backupDir(dir: string): string {
  return join(dir, '备份');
}

/** 建一份带数据的库、备一份、关掉，返回备份路径。 */
function seedDbWithBackup(dir: string): string {
  const store = openStore(dbPath(dir), migrationsDir, { backupDir: backupDir(dir) });
  try {
    store.db
      .prepare(
        'INSERT INTO settings(key, value, default_value_at_version, updated_at) VALUES(?,?,?,?)',
      )
      .run('theme', 'dark', 'v1', 1);
    const backup = backupDatabase(store.db, backupDir(dir));
    expect(backup.ok).toBe(true);
    return backup.ok ? backup.path : '';
  } finally {
    store.close();
  }
}

/** 造坏库：往库文件写一段不是 SQLite 的字节。 */
function corrupt(path: string): void {
  writeFileSync(path, '这不是一个 SQLite 库，只是垃圾字节');
}

function archivedNames(dir: string): string[] {
  return readdirSync(dir).filter((name) => name.startsWith('settings.db.损坏-'));
}

afterEach(() => {
  for (const dir of temporaryDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe('坏库自动恢复', () => {
  it('坏库打不开时拿最新好备份顶回来，并记下恢复结果', () => {
    const dir = tempDir();
    const good = seedDbWithBackup(dir);
    corrupt(dbPath(dir));

    const store = openStore(dbPath(dir), migrationsDir, { backupDir: backupDir(dir) });
    try {
      expect(store.db.prepare('SELECT value FROM settings WHERE key = ?').get('theme')).toEqual({
        value: 'dark',
      });
      expect(store.restoreResult).not.toBeNull();
      expect(store.restoreResult?.restoredFrom).toBe(good);
      expect(typeof store.restoreResult?.at).toBe('number');
      // 坏库留档了，没被悄悄删掉。
      expect(archivedNames(dir).filter((name) => !name.endsWith('-wal'))).toHaveLength(1);
    } finally {
      store.close();
    }
  });

  it('好库照常打开，不会无端恢复', () => {
    const dir = tempDir();
    seedDbWithBackup(dir);
    const store = openStore(dbPath(dir), migrationsDir, { backupDir: backupDir(dir) });
    try {
      expect(store.restoreResult).toBeNull();
      expect(archivedNames(dir)).toEqual([]);
    } finally {
      store.close();
    }
  });

  it('无可用备份时照常抛错，坏库不被动过', () => {
    const dir = tempDir();
    corrupt(dbPath(dir));
    expect(() => openStore(dbPath(dir), migrationsDir, { backupDir: backupDir(dir) })).toThrow();
    expect(existsSync(dbPath(dir))).toBe(true);
    expect(archivedNames(dir)).toEqual([]);
  });
});

describe('restoreFromBackup', () => {
  it('坏的 db 和 -wal 一起留档、-shm 删掉，好备份复制成 db', () => {
    const dir = tempDir();
    const good = seedDbWithBackup(dir);
    corrupt(dbPath(dir));
    const wal = dbPath(dir) + '-wal';
    const shm = dbPath(dir) + '-shm';
    writeFileSync(wal, '坏掉的 WAL');
    writeFileSync(shm, '坏掉的 SHM');

    const result: RestoreResult = restoreFromBackup(dbPath(dir), good);
    expect(result.restoredFrom).toBe(good);
    expect(existsSync(wal)).toBe(false);
    expect(existsSync(shm)).toBe(false);
    const archived = archivedNames(dir);
    expect(archived.some((name) => !name.endsWith('-wal'))).toBe(true);
    expect(archived.some((name) => name.endsWith('-wal'))).toBe(true);

    const db = new DatabaseSync(dbPath(dir));
    try {
      expect(db.prepare('SELECT value FROM settings WHERE key = ?').get('theme')).toEqual({
        value: 'dark',
      });
    } finally {
      db.close();
    }
  });

  it('备份不存在时先报错，不动坏库', () => {
    const dir = tempDir();
    corrupt(dbPath(dir));
    expect(() => restoreFromBackup(dbPath(dir), join(dir, '没有.db'))).toThrow();
    expect(archivedNames(dir)).toEqual([]);
    expect(existsSync(dbPath(dir))).toBe(true);
  });
});

describe('listBackups / pickLatestGood', () => {
  it('按时间倒序列出，最新的坏了就往前退一份', async () => {
    const dir = tempDir();
    const store = openStore(dbPath(dir), migrationsDir, { backupDir: backupDir(dir) });
    try {
      const older = backupDatabase(store.db, backupDir(dir));
      expect(older.ok).toBe(true);
      store.db.prepare('UPDATE settings SET value = ? WHERE key = ?').run('light', 'theme');
      await new Promise((resolve) => setTimeout(resolve, 5));
      const newest = backupDatabase(store.db, backupDir(dir));
      expect(newest.ok).toBe(true);
      if (!older.ok || !newest.ok) {
        return;
      }
      expect(listBackups(backupDir(dir))).toEqual([newest.path, older.path]);
      expect(pickLatestGood(backupDir(dir))).toBe(newest.path);

      corrupt(newest.path);
      expect(pickLatestGood(backupDir(dir))).toBe(older.path);
      corrupt(older.path);
      expect(pickLatestGood(backupDir(dir))).toBeNull();
    } finally {
      store.close();
    }
  });

  it('目录不存在时当作没有备份', () => {
    const dir = tempDir();
    expect(listBackups(join(dir, '根本没有'))).toEqual([]);
    expect(pickLatestGood(join(dir, '根本没有'))).toBeNull();
  });
});
