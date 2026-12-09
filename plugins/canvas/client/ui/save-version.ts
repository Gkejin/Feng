/**
 * 画布存盘的版本基线：存盘时带上读到这张画布时的 updatedAt（baseUpdatedAt），
 * 别处先存过，后端回冲突、不整份盖掉。基线怎么取、怎么更新写成纯函数，单测直接引。
 */
import type { CanvasSummary } from './api';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** updatedAt 换成毫秒数，和后端比对时的算法一致；数字、ISO 时间都认，认不出给 null。 */
export function versionOf(value: unknown): number | null {
  if (typeof value === 'number') return Number.isFinite(value) && value > 0 ? value : null;
  if (typeof value === 'string' && value !== '') {
    const parsed = Date.parse(value);
    return Number.isNaN(parsed) ? null : parsed;
  }
  return null;
}

/** 回执里 canvas.updatedAt 那一段（存盘成功时后端回整份新画布）；没有给 null。 */
export function replyVersionOf(fields: Record<string, unknown>): number | null {
  const canvas = fields['canvas'];
  return isRecord(canvas) ? versionOf(canvas['updatedAt']) : null;
}

/** 画布清单里这张画布的 updatedAt；清单里没有给 null。 */
export function listedVersionOf(list: readonly CanvasSummary[], name: string): number | null {
  const found = list.find((item) => item.name === name);
  return found === undefined ? null : versionOf(found.updatedAt);
}

/** 存盘命令的参数：基线已知才带 baseUpdatedAt，不知道就照旧整份存。 */
export function saveFieldsOf(
  name: string,
  canvas: unknown,
  base: number | null,
): Record<string, unknown> {
  return base === null ? { name, canvas } : { name, canvas, baseUpdatedAt: base };
}
