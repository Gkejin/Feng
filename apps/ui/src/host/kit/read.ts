/**
 * 从基座推来的事件里逐项读值：读不到就给安全默认值，后端多加字段不影响界面，少了字段界面照常画。
 */

export type Dict = Readonly<Record<string, unknown>>;

export function asDict(value: unknown): Dict {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Dict)
    : {};
}

export function text(value: unknown, fallback = ''): string {
  return typeof value === 'string' ? value : fallback;
}

export function count(value: unknown, fallback = 0): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

export function list(value: unknown): readonly unknown[] {
  return Array.isArray(value) ? value : [];
}
