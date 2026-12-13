/**
 * 「回到这句之前」确认按钮背后的一道闸：还原会收起对话、退回文件，
 * 上一次还没回话时再点不发，免得连点退两次；回话了（成或不成）才放开。
 */
export function restoreGate(): (run: () => Promise<void>) => Promise<void> | null {
  let pending = false;
  return (run) => {
    if (pending) return null;
    pending = true;
    return run().finally(() => {
      pending = false;
    });
  };
}
