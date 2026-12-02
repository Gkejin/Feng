import { closeSync, mkdirSync, openSync, readFileSync, rmSync, writeSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { BaseRuntimeAddress } from '@feng/contracts';
import { RUNTIME_DIR_NAME, runtimeAddressPath } from './data-dir';

/**
 * 同一个数据文件夹只起一个基座：两个进程同时开库会互相抢、把库写坏。
 * 占位靠一把独占创建的锁文件（放在数据文件夹/运行/，和数据文件夹一一对应），
 * 后来者拿不到锁时读地址文件，pid 还活着就把已有实例的地址交回去。
 */
export const INSTANCE_LOCK_FILE_NAME = '基座.lock';

/** 锁文件：数据文件夹/运行/基座.lock。 */
export function instanceLockPath(dataRoot: string): string {
  return join(dataRoot, RUNTIME_DIR_NAME, INSTANCE_LOCK_FILE_NAME);
}

/** 锁里记着占位的进程，下一趟启动照 pid 判断上一趟是活着还是死着退的。 */
export interface InstanceLock {
  readonly pid: number;
  readonly startedAt: string;
}

/** 拿锁的结果：拿到了（带释放函数），或者已有实例（带它的地址，地址还没写出来时为空）。 */
export type SingleInstanceResult =
  | { readonly kind: 'acquired'; readonly release: () => void }
  | { readonly kind: 'busy'; readonly address: BaseRuntimeAddress | null };

/** 进程还活着没有：EPERM 说明进程在、只是没权限给它发信号，也算活着。 */
export function isProcessAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) {
    return false;
  }
  try {
    process.kill(pid, 0);
    return true;
  } catch (error: unknown) {
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
}

/** 读运行地址；文件不在、写了一半、字段不全都当没有。 */
export function readRuntimeAddress(file: string): BaseRuntimeAddress | null {
  try {
    const parsed = JSON.parse(readFileSync(file, 'utf8')) as Partial<BaseRuntimeAddress>;
    if (
      typeof parsed.port !== 'number' ||
      typeof parsed.token !== 'string' ||
      typeof parsed.pid !== 'number' ||
      typeof parsed.version !== 'string' ||
      typeof parsed.startedAt !== 'string'
    ) {
      return null;
    }
    return {
      port: parsed.port,
      token: parsed.token,
      pid: parsed.pid,
      version: parsed.version,
      startedAt: parsed.startedAt,
      // 老地址文件没有这个字段：补空串，不要因为多一个字段就把旧实例当不存在。
      programRoot: typeof parsed.programRoot === 'string' ? parsed.programRoot : '',
    };
  } catch {
    return null;
  }
}

/** 锁里记的 pid；文件不在或内容不完整都当没有。 */
function readLockPid(file: string): number | null {
  try {
    const parsed = JSON.parse(readFileSync(file, 'utf8')) as Partial<InstanceLock>;
    if (typeof parsed.pid !== 'number' || !Number.isInteger(parsed.pid) || parsed.pid <= 0) {
      return null;
    }
    return parsed.pid;
  } catch {
    return null;
  }
}

/** 独占创建（wx）：文件已经在就是别的进程先占了，返回 false，不动它。 */
function tryTakeLock(file: string, pid: number): boolean {
  let fd: number;
  try {
    fd = openSync(file, 'wx', 0o600);
  } catch (error: unknown) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') {
      return false;
    }
    throw error;
  }
  try {
    const lock: InstanceLock = { pid, startedAt: new Date().toISOString() };
    writeSync(fd, `${JSON.stringify(lock)}\n`);
  } finally {
    closeSync(fd);
  }
  return true;
}

function removeFile(file: string): void {
  try {
    rmSync(file, { force: true });
  } catch {
    // 删不掉（盘只读、已经被别人清掉）不能挡住启动，下一趟会再判一次。
  }
}

/** 放锁：只删自己那把，锁已经被别的进程接管时不动。 */
function releaseLock(file: string, pid: number): void {
  if (readLockPid(file) !== pid) {
    return;
  }
  removeFile(file);
}

/**
 * 按数据文件夹拿单实例锁。拿不到锁时读地址文件：pid 还活着就是已有实例，把地址交回去；
 * pid 已经死了（上一趟崩了、被杀）就是没清干净的旧锁，清掉旧锁和旧地址再拿一次。
 */
export function acquireSingleInstance(
  dataRoot: string,
  options: { readonly pid?: number } = {},
): SingleInstanceResult {
  const pid = options.pid ?? process.pid;
  const lockFile = instanceLockPath(dataRoot);
  const addressFile = runtimeAddressPath(dataRoot);
  mkdirSync(dirname(lockFile), { recursive: true });
  if (tryTakeLock(lockFile, pid)) {
    return { kind: 'acquired', release: () => releaseLock(lockFile, pid) };
  }
  const address = readRuntimeAddress(addressFile);
  const ownerPid = address?.pid ?? readLockPid(lockFile);
  if (ownerPid !== null && isProcessAlive(ownerPid)) {
    return { kind: 'busy', address };
  }
  removeFile(lockFile);
  removeFile(addressFile);
  if (tryTakeLock(lockFile, pid)) {
    return { kind: 'acquired', release: () => releaseLock(lockFile, pid) };
  }
  // 清掉旧锁的一瞬间被别的进程抢了先：照旧当已有实例，它的地址可能还没写出来。
  return { kind: 'busy', address: readRuntimeAddress(addressFile) };
}
