import { STORE_FAULT_MESSAGE_TYPE, type StoreFaultMessage } from '@feng/contracts';
import type { DiskFault } from '@feng/store';

interface ParentPortLike {
  postMessage(message: unknown): void;
}

function currentParentPort(): ParentPortLike | null {
  return (process as NodeJS.Process & { parentPort?: ParentPortLike | null }).parentPort ?? null;
}

export function buildStoreFaultMessage(fault: DiskFault): StoreFaultMessage {
  return { type: STORE_FAULT_MESSAGE_TYPE, code: fault.code, reason: fault.reason, at: fault.at };
}

/**
 * 数据盘读写出错、库已停写时，经 parentPort 告诉壳：壳出横幅、让界面把写的按钮关掉，
 * 等用户点「重新连上」再重拉基座。先发消息后记日志：日志文件多半也在同一块盘上，可能写不进去。
 */
export function reportStoreFault(
  fault: DiskFault,
  writeLog: (message: string) => void,
  parentPort: ParentPortLike | null = currentParentPort(),
): void {
  try {
    parentPort?.postMessage(buildStoreFaultMessage(fault));
  } finally {
    writeLog(`数据盘读写出错，已停下写入：${fault.code} ${fault.reason}`);
  }
}
