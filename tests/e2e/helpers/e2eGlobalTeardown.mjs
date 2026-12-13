import process from 'node:process';
import { releaseMachineE2ELock } from './e2eLock.mjs';
import { changedRealFiles, realFilesChangedMessage } from './realFiles.mjs';
import { sweepE2ETempDirs } from './e2eTempDirs.mjs';

export default async function globalTeardown() {
  const before = process.env['PA_E2E_REAL_FILES'];
  // 各进程退出时各收各的，被强关就漏；趁还握着机器锁再扫一遍
  const left = sweepE2ETempDirs();
  if (left.length > 0) {
    process.stderr.write(
      `[e2e 收尾] ${left.length} 个临时目录删不掉，多半还被占着，下一轮跑完再收：\n  ${left.join('\n  ')}\n`,
    );
  }
  // 收尾出错要用退出码报，不在收尾里抛：抛了会打断 reporter 的 onEnd，JSON 报告就写不出来。
  try {
    await releaseMachineE2ELock();
  } catch (error) {
    process.stderr.write(
      `[e2e 收尾] 放不开机器锁：${error instanceof Error ? error.message : String(error)}\n`,
    );
    process.exitCode = 1;
  }
  if (before === undefined) return;
  try {
    const changed = changedRealFiles(JSON.parse(before));
    if (changed.length > 0) {
      process.stderr.write(`[e2e 收尾] ${realFilesChangedMessage(changed)}\n`);
      process.exitCode = 1;
    }
  } catch (error) {
    process.stderr.write(
      `[e2e 收尾] 比对真文件失败：${error instanceof Error ? error.message : String(error)}\n`,
    );
    process.exitCode = 1;
  }
}
