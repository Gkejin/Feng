/**
 * 「重启完成更新」「更新到 X」「装这个」「检查更新」这几下都发给主进程，状态推回来之前按钮还亮着；
 * 连点会把同一件事（或换版、装旧版两件事）一起发出去。几下共用一道闸：上一次还没回话时再点不发，回 null。
 */
export function oneAtATime(): <T>(run: () => Promise<T>) => Promise<T> | null {
  let pending = false;
  return (run) => {
    if (pending) return null;
    pending = true;
    return run().finally(() => {
      pending = false;
    });
  };
}
