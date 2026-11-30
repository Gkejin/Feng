/**
 * 包内私有副本：与 apps/风/src/utils/text.ts 的 truthyOr 行为一致。
 * 风那份保持不动，本包自带一份，避免内核反向依赖应用层工具模块。
 */
/** Preserve the original truthy-fallback behavior without `||`. */
export function truthyOr<T>(value: T | undefined, fallback: T): T {
  if (value) return value;
  return fallback;
}
