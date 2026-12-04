import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it } from 'vitest';
import { BACKUP_INTERVAL_MS } from '@feng/store';
import { BACKUP_CHECK_INTERVAL_MS, startBackupSchedule } from '../../apps/base/src/backup-schedule';

const temporaryDirs: string[] = [];

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'base-backup-schedule-test-'));
  temporaryDirs.push(dir);
  return dir;
}

function backupFiles(dir: string): string[] {
  return readdirSync(dir)
    .filter((name) => /^settings-\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}Z\.db$/.test(name))
    .sort();
}

/** 开一个不带迁移的空库，写一行当数据。备份函数只认连接，不认表结构。 */
function openFilledDb(path: string): DatabaseSync {
  const db = new DatabaseSync(path);
  db.exec('CREATE TABLE notes(id INTEGER PRIMARY KEY, body TEXT)');
  db.prepare('INSERT INTO notes(body) VALUES(?)').run('一行');
  return db;
}

/** 假时钟加假定时器：现在几点、到没到点都由测试说了算，fire() 手动触发到点的检查。 */
function fakeClock() {
  let nowMs = Date.now();
  let interval: { handle: number; handler: () => void; ms: number } | null = null;
  let nextHandle = 1;
  return {
    now: () => nowMs,
    advance: (ms: number) => {
      nowMs += ms;
    },
    setInterval: (handler: () => void, ms: number): number => {
      interval = { handle: nextHandle, handler, ms };
      return nextHandle++;
    },
    clearInterval: (handle: number): void => {
      if (interval?.handle === handle) {
        interval = null;
      }
    },
    fire: () => {
      if (interval !== null) {
        interval.handler();
      }
    },
    intervalOf: () => interval?.ms ?? 0,
  };
}

function scheduleOf(
  db: DatabaseSync,
  dir: string,
  clock: ReturnType<typeof fakeClock>,
  logs: string[],
): ReturnType<typeof startBackupSchedule<number>> {
  return startBackupSchedule<number>(db, dir, {
    now: clock.now,
    setInterval: clock.setInterval,
    clearInterval: clock.clearInterval,
    log: (message: string) => logs.push(message),
  });
}

afterEach(() => {
  for (const dir of temporaryDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe('startBackupSchedule', () => {
  it('启动先备一次，不记日志', () => {
    const dir = tempDir();
    const db = openFilledDb(join(dir, 'settings.db'));
    try {
      const clock = fakeClock();
      const logs: string[] = [];
      const stop = scheduleOf(db, join(dir, '备份'), clock, logs);
      expect(backupFiles(join(dir, '备份'))).toHaveLength(1);
      expect(logs).toEqual([]);
      stop();
      expect(clock.intervalOf()).toBe(0);
    } finally {
      db.close();
    }
  });

  it('每 6 小时查一次，到点才再备', () => {
    const dir = tempDir();
    const db = openFilledDb(join(dir, 'settings.db'));
    try {
      const clock = fakeClock();
      const stop = scheduleOf(db, join(dir, '备份'), clock, []);
      expect(clock.intervalOf()).toBe(BACKUP_CHECK_INTERVAL_MS);
      // 启动时备的那份还没到 24 小时：到点查了也不备。
      clock.advance(BACKUP_CHECK_INTERVAL_MS);
      clock.fire();
      expect(backupFiles(join(dir, '备份'))).toHaveLength(1);
      // 超过 24 小时：到点查了再备一份。
      clock.advance(BACKUP_INTERVAL_MS);
      clock.fire();
      expect(backupFiles(join(dir, '备份'))).toHaveLength(2);
      stop();
    } finally {
      db.close();
    }
  });

  it('备份失败只记一行日志，不抛出去', () => {
    const dir = tempDir();
    const db = openFilledDb(join(dir, 'settings.db'));
    db.close(); // 连接已关：VACUUM INTO 会失败，和 store-backup 测试同一招。
    const clock = fakeClock();
    const logs: string[] = [];
    const stop = scheduleOf(db, join(dir, '备份'), clock, logs);
    expect(logs).toHaveLength(1);
    expect(logs[0]).toContain('设置库备份失败');
    stop();
  });

  it('停止后清掉定时器，不再触发', () => {
    const dir = tempDir();
    const db = openFilledDb(join(dir, 'settings.db'));
    try {
      const clock = fakeClock();
      const logs: string[] = [];
      const stop = scheduleOf(db, join(dir, '备份'), clock, logs);
      stop();
      const before = backupFiles(join(dir, '备份')).length;
      clock.advance(BACKUP_INTERVAL_MS + BACKUP_CHECK_INTERVAL_MS);
      clock.fire();
      expect(backupFiles(join(dir, '备份'))).toHaveLength(before);
      expect(logs).toEqual([]);
    } finally {
      db.close();
    }
  });
});
