import { lstatSync, readdirSync, rmdirSync, rmSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';

/**
 * 先把目录里的符号链接和目录联接（junction）逐个拆掉，只拆链接本身、不进链接指向的地方。
 * Node 24 在 Windows 上的 rmSync 递归删含联接的目录会报 ENOTEMPTY，留下残目录。
 */
function unlinkLinksInside(dir: string): void {
  let names: string[];
  try {
    names = readdirSync(dir);
  } catch {
    return;
  }
  for (const name of names) {
    const path = join(dir, name);
    let stat;
    try {
      stat = lstatSync(path);
    } catch {
      continue;
    }
    if (stat.isSymbolicLink()) {
      try {
        unlinkSync(path);
      } catch {
        // Windows 上指向目录的链接要按目录拆。
        rmdirSync(path);
      }
    } else if (stat.isDirectory()) {
      unlinkLinksInside(path);
    }
  }
}

/**
 * 单测在系统临时目录（%TEMP%）下建的 pa- 目录统一从这里收尾。
 *
 * Windows 上 sqlite / git 刚关掉的句柄不是立刻释放的，rmSync 一次删干净
 * 会撞 EBUSY/EPERM；这里多试几次（fs 自带的 maxRetries 管 EBUSY/EPERM 等
 * 常见占用错误，外面再套一层重试兜底），删不掉才把错误抛给测试。
 * 目录里有联接时先拆链接再删，见 unlinkLinksInside。
 */
export function removeTempDirSync(dir: string): void {
  const maxAttempts = 5;
  let lastError: unknown;
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    try {
      unlinkLinksInside(dir);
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
