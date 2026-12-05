import { DEFAULT_BACKUP_KEEP, maybeBackup, type BackupSchedule } from '@feng/store';
import type { DatabaseSync } from 'node:sqlite';

/**
 * 设置库整份备份的定时触发：启动先查一次（maybeBackup 自己看最新那份到没到档位间隔，到了才真备），
 * 之后按档位定期再查。到没到点由 maybeBackup 按同一档位把关，查勤一点是让失败的那次有机会补上。
 * 失败只记一行日志，不挡启动、不弹窗。
 */

/** 三档各自的查勤间隔：比备份间隔短，失败的那次才有机会补上。 */
export const BACKUP_CHECK_INTERVALS: Readonly<Record<BackupSchedule, number>> = {
  hourly: 10 * 60 * 1000,
  daily: 60 * 60 * 1000,
  weekly: 6 * 60 * 60 * 1000,
};

/** 默认档位（每周）的查勤间隔：留给沿用旧常量的调用方。 */
export const BACKUP_CHECK_INTERVAL_MS = BACKUP_CHECK_INTERVALS.weekly;

export interface BackupScheduleOptions<T = unknown> {
  /** 当前时间（毫秒）：测试里传假时钟。 */
  now(): number;
  /** 定时器：返回的句柄交给 clearInterval 取消。 */
  setInterval(handler: () => void, ms: number): T;
  clearInterval(handle: T): void;
  /** 备份出错时记一行日志。 */
  log(message: string): void;
  /** 当前档位：每次查勤和每次重设节奏都重新读，设置里改了档位不用重建整个定时器。 */
  getSchedule(): BackupSchedule;
}

/** 定时备份的把手：退出时 stop()，设置里改了档位就 reschedule() 按新档位重设节奏。 */
export interface BackupScheduleHandle {
  stop(): void;
  reschedule(): void;
}

/** 档位不认识时按每周走：设置里写坏了也不该把备份停掉。 */
export function normalizeBackupSchedule(value: unknown): BackupSchedule {
  return value === 'hourly' || value === 'daily' || value === 'weekly' ? value : 'weekly';
}

/** 某档位的查勤间隔；档位写坏了按每周，绝不返回 undefined 把定时器停掉。 */
export function checkIntervalOf(schedule: BackupSchedule): number {
  return BACKUP_CHECK_INTERVALS[normalizeBackupSchedule(schedule)];
}

/** 启动先查一次，再按档位定期查；返回 stop/reschedule 两个把手。 */
export function startBackupSchedule<T>(
  db: DatabaseSync,
  dir: string,
  options: BackupScheduleOptions<T>,
): BackupScheduleHandle {
  const run = (): void => {
    const schedule = normalizeBackupSchedule(options.getSchedule());
    const result = maybeBackup(db, dir, options.now(), DEFAULT_BACKUP_KEEP, schedule);
    if (!result.ok) {
      options.log(`设置库备份失败：${result.error}`);
    }
  };
  run();
  let handle = options.setInterval(run, checkIntervalOf(options.getSchedule()));
  return {
    stop: () => {
      options.clearInterval(handle);
    },
    reschedule: () => {
      options.clearInterval(handle);
      handle = options.setInterval(run, checkIntervalOf(options.getSchedule()));
    },
  };
}
