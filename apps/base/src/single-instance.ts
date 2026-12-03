import {
  closeSync,
  linkSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  rmSync,
  writeSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import type { BaseRuntimeAddress } from '@feng/contracts';
import { RUNTIME_DIR_NAME, runtimeAddressPath } from './data-dir';

/**
 * 同一个数据文件夹只起一个基座：两个进程同时开库会互相抢、把库写坏。
 * 占位靠一把独占创建的锁文件（放在数据文件夹/运行/，和数据文件夹一一对应），
 * 后来者拿不到锁时读地址文件，pid 还活着就把已有实例的地址交回去。
 *
 * 锁文件由「先把 pid 写进临时文件、再硬链接成锁文件」拿：硬链接只在目标不存在时成功（EEXIST），
 * 是原子操作，别人要么看不到锁、要么看到的锁里已经有完整的 pid。旧实现先 openSync(file,'wx')
 * 再 writeSync，中间那一瞬锁文件是空的，后来者读不出 pid 就当死锁删掉、两边都进了开库流程。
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

/**
 * 锁文件里的 pid：'live' 活着、'dead' 确实死了、'unknown' 内容读不出来。
 * 'unknown' 表示别的进程正在写这把锁（或文件坏了），一律按有人占着处理，绝不能删。
 */
type LockOwner =
  { readonly kind: 'live' | 'dead'; readonly pid: number } | { readonly kind: 'unknown' };

function readLockOwner(file: string): LockOwner {
  let parsed: Partial<InstanceLock>;
  try {
    parsed = JSON.parse(readFileSync(file, 'utf8')) as Partial<InstanceLock>;
  } catch {
    return { kind: 'unknown' };
  }
  if (typeof parsed.pid !== 'number' || !Number.isInteger(parsed.pid) || parsed.pid <= 0) {
    return { kind: 'unknown' };
  }
  return { kind: isProcessAlive(parsed.pid) ? 'live' : 'dead', pid: parsed.pid };
}

/** 每把临时文件都得独立命名：两个进程同时抢锁时不能共用同一个临时路径。 */
function scratchPath(lockFile: string): string {
  return `${lockFile}.${process.pid}.${Math.random().toString(36).slice(2)}.tmp`;
}

/**
 * 原子拿锁：先把 pid 写进临时文件，再 linkSync 成锁文件。硬链接只在目标不存在时成功，
 * 成功时锁文件一出现就是写好的内容，不存在「锁在、pid 还没落盘」的窗口。
 */
function tryTakeLock(file: string, pid: number): boolean {
  const scratch = scratchPath(file);
  let fd: number;
  try {
    fd = openSync(scratch, 'wx', 0o600);
  } catch (error: unknown) {
    removeFile(scratch);
    throw error;
  }
  try {
    const lock: InstanceLock = { pid, startedAt: new Date().toISOString() };
    writeSync(fd, `${JSON.stringify(lock)}\n`);
  } finally {
    closeSync(fd);
  }
  try {
    linkSync(scratch, file);
  } catch (error: unknown) {
    removeFile(scratch);
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') {
      return false;
    }
    throw error;
  }
  removeFile(scratch);
  return true;
}

function removeFile(file: string): void {
  try {
    rmSync(file, { force: true });
  } catch {
    // 删不掉（盘只读、已经被别人清掉）不能挡住启动，下一趟会再判一次。
  }
}

/**
 * 原子地清掉死锁：把锁文件挪到一条唯一的名字下，挪成功的人才取得接管权。
 * 两个进程同时判死锁时只有一个挪得动，另一个下一次循环读到的是新锁，老老实实当 busy。
 */
function claimStaleLock(file: string): boolean {
  const claimed = scratchPath(file);
  try {
    renameSync(file, claimed);
  } catch (error: unknown) {
    return (error as NodeJS.ErrnoException).code === 'ENOENT';
  }
  removeFile(claimed);
  return true;
}

/** 放锁：只删自己那把，锁已经被别的进程接管时不动。 */
function releaseLock(file: string, pid: number): void {
  const owner = readLockOwner(file);
  if (owner.kind !== 'live' || owner.pid !== pid) {
    return;
  }
  removeFile(file);
}

/**
 * 按数据文件夹拿单实例锁。拿不到锁时读地址文件：pid 还活着就是已有实例，把地址交回去；
 * 只有锁里的 pid 确实死了（上一趟崩了、被杀）才清掉旧锁和旧地址再拿一次。
 * 锁文件读不出 pid（正在写、坏了）一律按已有实例处理，绝不删别人的锁。
 */
export function acquireSingleInstance(
  dataRoot: string,
  options: { readonly pid?: number } = {},
): SingleInstanceResult {
  const pid = options.pid ?? process.pid;
  const lockFile = instanceLockPath(dataRoot);
  const addressFile = runtimeAddressPath(dataRoot);
  mkdirSync(dirname(lockFile), { recursive: true });
  for (;;) {
    if (tryTakeLock(lockFile, pid)) {
      return { kind: 'acquired', release: () => releaseLock(lockFile, pid) };
    }
    const address = readRuntimeAddress(addressFile);
    const owner = readLockOwner(lockFile);
    if (owner.kind !== 'dead') {
      // 'live' 是已有实例；'unknown' 是别人正拿着、还没把 pid 写进去，都不能抢。
      return { kind: 'busy', address };
    }
    // pid 确实死了：原子接管死锁；两个进程同时判死锁时只有一个挪得动。
    if (!claimStaleLock(lockFile)) {
      continue;
    }
    removeFile(addressFile);
    // 接管后链接可能被别的进程抢了，回到循环重判：要么拿到，要么 busy。
  }
}
