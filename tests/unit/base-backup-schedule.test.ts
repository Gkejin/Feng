import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it } from 'vitest';
import { BACKUP_INTERVALS, type BackupSchedule } from '@feng/store';
import {
  BACKUP_CHECK_INTERVALS,
  BACKUP_CHECK_INTERVAL_MS,
  normalizeBackupSchedule,
  startBackupSchedule,
} from '../../apps/base/src/backup-schedule';

const temporaryDirs: string[] = [];

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'base-backup-schedule-test-'));
  temporaryDirs.push(dir);
  return dir;
}

function backupFiles(dir: string): string[] {
  try {
    return readdirSync(dir)
      .filter((name) => name.startsWith('settings-') && name.endsWith('.db'))
      .sort();
  } catch {
    return [];
  }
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

/** 档位由测试持有一份，改它就像在校设置里改档位。 */
function scheduleOf(
  db: DatabaseSync,
  dir: string,
  clock: ReturnType<typeof fakeClock>,
  logs: string[],
  schedule: () => BackupSchedule,
): ReturnType<typeof startBackupSchedule<number>> {
  return startBackupSchedule<number>(db, dir, {
    now: clock.now,
    setInterval: clock.setInterval,
    clearInterval: clock.clearInterval,
    log: (message: string) => logs.push(message),
    getSchedule: schedule,
  });
}

afterEach(() => {
  for (const dir of temporaryDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe('startBackupSchedule', () => {
  it('默认每周：启动先备一次，之后每 6 小时查一次', () => {
    const dir = tempDir();
    const db = openFilledDb(join(dir, 'settings.db'));
    try {
      const clock = fakeClock();
      const logs: string[] = [];
      const trigger = scheduleOf(db, join(dir, '备份'), clock, logs, () => 'weekly');
      expect(backupFiles(join(dir, '备份'))).toHaveLength(1);
      expect(logs).toEqual([]);
      expect(clock.intervalOf()).toBe(BACKUP_CHECK_INTERVAL_MS);
      expect(clock.intervalOf()).toBe(BACKUP_CHECK_INTERVALS.weekly);
      expect(BACKUP_CHECK_INTERVAL_MS).toBe(BACKUP_CHECK_INTERVALS.weekly);
      trigger.stop();
      expect(clock.intervalOf()).toBe(0);
    } finally {
      db.close();
    }
  });

  it('每小时档：查勤跟着变成 10 分钟一次，满一小时才再备一份', () => {
    const dir = tempDir();
    const db = openFilledDb(join(dir, 'settings.db'));
    try {
      const clock = fakeClock();
      const trigger = scheduleOf(db, join(dir, '备份'), clock, [], () => 'hourly');
      expect(clock.intervalOf()).toBe(BACKUP_CHECK_INTERVALS.hourly);
      // 刚备过一份，10 分钟后再查不备。
      clock.advance(BACKUP_CHECK_INTERVALS.hourly);
      clock.fire();
      expect(backupFiles(join(dir, '备份'))).toHaveLength(1);
      // 满一小时：到点再备一份。
      clock.advance(BACKUP_INTERVALS.hourly);
      clock.fire();
      expect(backupFiles(join(dir, '备份'))).toHaveLength(2);
      trigger.stop();
    } finally {
      db.close();
    }
  });

  it('设置里改了档位：重设节奏后按新档位查、按新间隔备', () => {
    const dir = tempDir();
    const db = openFilledDb(join(dir, 'settings.db'));
    try {
      const clock = fakeClock();
      let current: BackupSchedule = 'weekly';
      const trigger = scheduleOf(db, join(dir, '备份'), clock, [], () => current);
      expect(clock.intervalOf()).toBe(BACKUP_CHECK_INTERVALS.weekly);

      // 改成每天：查勤从 6 小时缩到 1 小时，备份间隔从 7 天缩到 1 天。
      current = 'daily';
      trigger.reschedule();
      expect(clock.intervalOf()).toBe(BACKUP_CHECK_INTERVALS.daily);
      clock.advance(BACKUP_CHECK_INTERVALS.daily);
      clock.fire();
      expect(backupFiles(join(dir, '备份'))).toHaveLength(1);
      clock.advance(BACKUP_INTERVALS.daily);
      clock.fire();
      expect(backupFiles(join(dir, '备份'))).toHaveLength(2);
      trigger.stop();
    } finally {
      db.close();
    }
  });

  it('档位写坏了按每周走，备份不停', () => {
    expect(normalizeBackupSchedule('hourly')).toBe('hourly');
    expect(normalizeBackupSchedule('daily')).toBe('daily');
    expect(normalizeBackupSchedule('weekly')).toBe('weekly');
    expect(normalizeBackupSchedule('每月')).toBe('weekly');
    expect(normalizeBackupSchedule(undefined)).toBe('weekly');

    const dir = tempDir();
    const db = openFilledDb(join(dir, 'settings.db'));
    try {
      const clock = fakeClock();
      const trigger = scheduleOf(
        db,
        join(dir, '备份'),
        clock,
        [],
        () => 'monthly' as unknown as BackupSchedule,
      );
      expect(clock.intervalOf()).toBe(BACKUP_CHECK_INTERVALS.weekly);
      expect(backupFiles(join(dir, '备份'))).toHaveLength(1);
      trigger.stop();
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
    const trigger = scheduleOf(db, join(dir, '备份'), clock, logs, () => 'weekly');
    expect(logs).toHaveLength(1);
    expect(logs[0]).toContain('设置库备份失败');
    trigger.stop();
  });

  it('停止后清掉定时器，不再触发', () => {
    const dir = tempDir();
    const db = openFilledDb(join(dir, 'settings.db'));
    try {
      const clock = fakeClock();
      const logs: string[] = [];
      const trigger = scheduleOf(db, join(dir, '备份'), clock, logs, () => 'weekly');
      trigger.stop();
      const before = backupFiles(join(dir, '备份')).length;
      clock.advance(BACKUP_INTERVALS.weekly + BACKUP_CHECK_INTERVALS.weekly);
      clock.fire();
      expect(backupFiles(join(dir, '备份'))).toHaveLength(before);
      expect(logs).toEqual([]);
    } finally {
      db.close();
    }
  });
});
