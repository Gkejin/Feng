import { maybeBackup } from '@feng/store';
import type { DatabaseSync } from 'node:sqlite';

/**
 * 设置库整份备份的定时触发：启动先备一次（maybeBackup 自己看最新那份到没到 24 小时，到了才真备），
 * 之后每 6 小时再查一次。失败只记一行日志，不挡启动、不弹窗。
 */

/** 隔多久查一次：一天一备由 maybeBackup 把关，查勤一点是让失败的那次有机会补上。 */
export const BACKUP_CHECK_INTERVAL_MS = 6 * 60 * 60 * 1000;

export interface BackupScheduleOptions<T = unknown> {
  /** 当前时间（毫秒）：测试里传假时钟。 */
  now(): number;
  /** 定时器：返回的句柄交给 clearInterval 取消。 */
  setInterval(handler: () => void, ms: number): T;
  clearInterval(handle: T): void;
  /** 备份出错时记一行日志。 */
  log(message: string): void;
}

/** 启动先备一次，再每 6 小时查一次；返回停止函数，退出时调用清掉定时器。 */
export function startBackupSchedule<T>(
  db: DatabaseSync,
  dir: string,
  options: BackupScheduleOptions<T>,
): () => void {
  const run = (): void => {
    const result = maybeBackup(db, dir, options.now());
    if (!result.ok) {
      options.log(`设置库备份失败：${result.error}`);
    }
  };
  run();
  const handle = options.setInterval(run, BACKUP_CHECK_INTERVAL_MS);
  return () => {
    options.clearInterval(handle);
  };
}
