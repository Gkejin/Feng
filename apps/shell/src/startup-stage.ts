import { readFileSync } from 'node:fs';
import { parseStartupFailure, type StartupFailure } from '@feng/contracts';

/** 文件不在、读不了、内容不是约定形状，一律按「没有失败」，绝不把壳带崩。 */
export function readStartupFailure(filePath: string): StartupFailure | null {
  try {
    return parseStartupFailure(JSON.parse(readFileSync(filePath, 'utf8')) as unknown);
  } catch {
    return null;
  }
}
