import { rmSync } from 'node:fs';

/**
 * 单测在系统临时目录（%TEMP%）下建的 pa- 目录统一从这里收尾。
 *
 * Windows 上 sqlite / git 刚关掉的句柄不是立刻释放的，rmSync 一次删干净
 * 会撞 EBUSY/EPERM；这里多试几次（fs 自带的 maxRetries 管 EBUSY/EPERM 等
 * 常见占用错误，外面再套一层重试兜底），删不掉才把错误抛给测试。
 */
export function removeTempDirSync(dir: string): void {
  const maxAttempts = 5;
  let lastError: unknown;
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    try {
      rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
      return;
    } catch (error: unknown) {
      lastError = error;
      if (attempt < maxAttempts) {
        // 同步短睡，给 Windows 留出释放句柄的时间；个别上下文不支持就跳过等待直接再试。
        try {
          Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 60 * attempt);
        } catch {
          // 忽略等待失败，直接进行下一次重试。
        }
      }
    }
  }
  throw lastError;
}
