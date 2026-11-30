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
  await releaseMachineE2ELock();
  if (before === undefined) return;
  const changed = changedRealFiles(JSON.parse(before));
  if (changed.length > 0) throw new Error(realFilesChangedMessage(changed));
}
