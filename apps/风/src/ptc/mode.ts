// 工作模式解析。设置项名沿用风现有中文键「模式」，命令行参数沿用英文 --mode。
import { DEFAULT_WORK_MODE, type WorkMode } from './types.ts';

function parseWorkMode(value: unknown, source: string): WorkMode {
  if (value === 'ptc' || value === 'classic') return value;
  throw new Error(`${source}的工作模式无效: ${String(value)}（只支持 ptc 或 classic）`);
}

/** 命令行参数优先于设置项；都没有就用默认值（验收后是 ptc）。 */
export function resolveWorkMode(settings: { 模式?: unknown }, override?: string): WorkMode {
  if (override !== undefined) return parseWorkMode(override, '命令行参数 --mode');
  if (settings.模式 !== undefined) return parseWorkMode(settings.模式, '设置项「模式」');
  return DEFAULT_WORK_MODE;
}
