import { readFileSync, statSync } from 'node:fs';
import { parseStartupFailure, type StartupFailure } from '@feng/contracts';

/** 文件不在、读不了、内容不是约定形状，一律按「没有失败」，绝不把壳带崩。 */
export function readStartupFailure(filePath: string): StartupFailure | null {
  try {
    return parseStartupFailure(JSON.parse(readFileSync(filePath, 'utf8')) as unknown);
  } catch {
    return null;
  }
}

/**
 * 这一趟基座走到了哪一步：阶段文件在发起之后写过才算（旧的一趟留下的不算），读出它记的阶段名；
 * 没有、是旧的、读不了都回 null。等地址超时时记进窗口日志，看出卡在拿锁之前还是开库、装插件那几步。
 */
export function readStartupStageSince(filePath: string, sinceMs: number): string | null {
  try {
    if (statSync(filePath).mtimeMs < sinceMs - 1000) return null;
    const record = JSON.parse(readFileSync(filePath, 'utf8')) as unknown;
    const stage =
      typeof record === 'object' && record !== null
        ? (record as Record<string, unknown>)['stage']
        : undefined;
    return typeof stage === 'string' && stage !== '' ? stage : null;
  } catch {
    return null;
  }
}
