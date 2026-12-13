/**
 * 收尾判漏删的纯逻辑：只认「本次开跑后新增，且目录名带本次运行标记」的目录。
 * 别的会话/辅助蜂群同时建的 pa- 目录即便同前缀、也是新增，但不带本次标记，不算本次残留；
 * 本次建了没清掉的照样判红。只读不删。
 */
export function leakedTempDirs(
  before: ReadonlySet<string>,
  after: readonly string[],
  marker: string,
): string[] {
  const ownedPrefix = `pa-${marker}`;
  return after.filter((name) => !before.has(name) && name.startsWith(ownedPrefix)).sort();
}

/** 改动时间早于 maxAgeMs 以前的目录：没有哪次测试跑那么久，只会是进程被强关漏下的。 */
export function staleTempDirs(
  entries: readonly { readonly name: string; readonly mtimeMs: number }[],
  now: number,
  maxAgeMs: number,
): string[] {
  return entries
    .filter((entry) => now - entry.mtimeMs > maxAgeMs)
    .map((entry) => entry.name)
    .sort();
}
