import { execFileSync } from 'node:child_process';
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
import { AppError, type BaseRuntimeAddress } from '@feng/contracts';
import { RUNTIME_DIR_NAME, runtimeAddressPath } from './data-dir';
import { log } from './log';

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

/** 锁里记着占位的进程，下一趟启动照 pid 和启动时间判断上一趟是活着还是死着退的。 */
export interface InstanceLock {
  readonly pid: number;
  readonly startedAt: string;
}

/**
 * 拿锁的结果：拿到了（带释放函数），已有实例（带它的地址，地址还没写出来时为空），
 * 或者拿不到也接不了管（数据目录不可写、盘满，带原因；release 是空操作，调用方照常收尾）。
 */
export type SingleInstanceResult =
  | { readonly kind: 'acquired'; readonly release: () => void }
  | { readonly kind: 'busy'; readonly address: BaseRuntimeAddress | null }
  | { readonly kind: 'failed'; readonly reason: string; readonly release: () => void };

/** 接管死锁失败时的尝试上限：耗尽就明确失败，不再无限重试。 */
const MAX_STALE_CLAIM_ATTEMPTS = 5;
/** 每次接管失败后的退避时长（毫秒）。 */
const STALE_CLAIM_BACKOFF_MS = 200;

/** 同步睡一会儿：拿锁走的是同步流程，不能用异步定时器。 */
function sleepSync(ms: number): void {
  if (ms <= 0) {
    return;
  }
  const buffer = new SharedArrayBuffer(4);
  Atomics.wait(new Int32Array(buffer), 0, 0, ms);
}

/**
 * 取进程的启动时间（ISO 字符串），取不到返回 null。
 * 取不到时判活照旧只看 pid，不因平台差异把活进程当死锁。
 */
export function readProcessStartedAt(pid: number): string | null {
  if (!Number.isInteger(pid) || pid <= 0) {
    return null;
  }
  if (process.platform === 'win32') {
    try {
      const out = execFileSync(
        'powershell',
        [
          '-NoProfile',
          '-NonInteractive',
          '-Command',
          `try { ([DateTimeOffset](Get-Process -Id ${pid}).StartTime.ToUniversalTime()).ToUnixTimeMilliseconds() } catch { }`,
        ],
        { encoding: 'utf8', timeout: 3000, stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true },
      ).trim();
      const ms = Number(out);
      return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
    } catch {
      return null;
    }
  }
  if (process.platform === 'linux') {
    try {
      const stat = readFileSync(`/proc/${pid}/stat`, 'utf8');
      const fields = stat
        .slice(stat.lastIndexOf(')') + 2)
        .trim()
        .split(/\s+/);
      const ticks = Number(fields[19]);
      const btime = /^btime (\d+)/m.exec(readFileSync('/proc/stat', 'utf8'))?.[1];
      if (!Number.isFinite(ticks) || btime === undefined) {
        return null;
      }
      return new Date((Number(btime) + ticks / 100) * 1000).toISOString();
    } catch {
      return null;
    }
  }
  return null;
}

/**
 * 进程还活着没有：EPERM 说明进程在、只是没权限给它发信号，也算活着。
 * 传了 expectedStartedAt 时再比进程实际启动时间：明显晚于锁里记的时刻说明 pid 被复用，
 * 旧锁是另一个进程留下的死锁，可以接管；取不到启动时间就照旧只看 pid。
 */
export function isProcessAlive(
  pid: number,
  expectedStartedAt?: string | null,
  getStartedAt: (pid: number) => string | null = readProcessStartedAt,
): boolean {
  if (!Number.isInteger(pid) || pid <= 0) {
    return false;
  }
  let alive: boolean;
  try {
    process.kill(pid, 0);
    alive = true;
  } catch (error: unknown) {
    alive = (error as NodeJS.ErrnoException).code === 'EPERM';
  }
  if (!alive || !expectedStartedAt) {
    return alive;
  }
  const actual = getStartedAt(pid);
  if (actual === null) {
    return alive; // 取不到启动时间，照旧只看 pid。
  }
  const expectedTime = Date.parse(expectedStartedAt);
  const actualTime = Date.parse(actual);
  if (Number.isNaN(expectedTime) || Number.isNaN(actualTime)) {
    return alive; // 时间坏了别误判死锁。
  }
  // 锁里的 startedAt 是拿锁时刻，同一进程的真实启动只会更早；晚一大截就是 pid 复用。
  return actualTime <= expectedTime + 1500;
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

function readLockOwner(
  file: string,
  getStartedAt: (pid: number) => string | null = readProcessStartedAt,
): LockOwner {
  let parsed: Partial<InstanceLock>;
  try {
    parsed = JSON.parse(readFileSync(file, 'utf8')) as Partial<InstanceLock>;
  } catch {
    return { kind: 'unknown' };
  }
  if (typeof parsed.pid !== 'number' || !Number.isInteger(parsed.pid) || parsed.pid <= 0) {
    return { kind: 'unknown' };
  }
  return {
    kind: isProcessAlive(parsed.pid, parsed.startedAt, getStartedAt) ? 'live' : 'dead',
    pid: parsed.pid,
  };
}

/** 每把临时文件都得独立命名：两个进程同时抢锁时不能共用同一个临时路径。 */
function scratchPath(lockFile: string): string {
  return `${lockFile}.${process.pid}.${Math.random().toString(36).slice(2)}.tmp`;
}

type TakeLockResult =
  | { readonly kind: 'taken' }
  | { readonly kind: 'busy' }
  | { readonly kind: 'error'; readonly code: string | undefined };

/**
 * 原子拿锁：先把 pid 写进临时文件，再 linkSync 成锁文件。硬链接只在目标不存在时成功，
 * 成功时锁文件一出现就是写好的内容，不存在「锁在、pid 还没落盘」的窗口。
 * 文件系统错误（只读、盘满）返回失败结果交调用方转成明确失败，不再在这里直接 throw。
 */
function tryTakeLock(file: string, pid: number): TakeLockResult {
  const scratch = scratchPath(file);
  let fd: number;
  try {
    fd = openSync(scratch, 'wx', 0o600);
  } catch (error: unknown) {
    removeFile(scratch);
    const code = (error as NodeJS.ErrnoException).code;
    return code === 'EEXIST' ? { kind: 'busy' } : { kind: 'error', code };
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
    const code = (error as NodeJS.ErrnoException).code;
    return code === 'EEXIST' ? { kind: 'busy' } : { kind: 'error', code };
  }
  removeFile(scratch);
  return { kind: 'taken' };
}

function removeFile(file: string, onError?: (error: unknown) => void): void {
  try {
    rmSync(file, { force: true });
  } catch (error) {
    // 删不掉（盘只读、已经被别人清掉）不能挡住启动，下一趟会再判一次。
    onError?.(error);
  }
}

type ClaimStaleResult =
  | { readonly kind: 'claimed' }
  | { readonly kind: 'gone' }
  | { readonly kind: 'error'; readonly code: string | undefined };

/**
 * 原子地清掉死锁：把锁文件挪到一条唯一的名字下，挪成功的人才取得接管权。
 * 两个进程同时判死锁时只有一个挪得动，另一个下一次循环读到的是新锁，老老实实当 busy。
 * ENOENT 是别人已经清掉了锁，可以继续重判；其余错误（EACCES/EPERM/EBUSY）交调用方退避。
 */
function claimStaleLock(file: string): ClaimStaleResult {
  const claimed = scratchPath(file);
  try {
    renameSync(file, claimed);
  } catch (error: unknown) {
    const code = (error as NodeJS.ErrnoException).code;
    return code === 'ENOENT' ? { kind: 'gone' } : { kind: 'error', code };
  }
  removeFile(claimed);
  return { kind: 'claimed' };
}

/** 放锁：只删自己那把，锁已经被别的进程接管时不动。 */
function releaseLock(
  file: string,
  pid: number,
  getStartedAt: (pid: number) => string | null = readProcessStartedAt,
): void {
  const owner = readLockOwner(file, getStartedAt);
  if (owner.kind !== 'live' || owner.pid !== pid) {
    return;
  }
  removeFile(file);
}

/** 拿锁失败的明确原因：盘满和只读（权限）分开说清楚。 */
function describeLockFailure(code: string | undefined): string {
  if (code === 'ENOSPC' || code === 'EDQUOT' || code === 'EFBIG') {
    return '磁盘满';
  }
  return '数据目录不可写';
}

/** 失败结果：带 noop release，调用方照常放进退出清理，不会踩到 undefined。 */
function failure(reason: string): SingleInstanceResult {
  return { kind: 'failed', reason, release: () => undefined };
}

export interface AcquireSingleInstanceOptions {
  readonly pid?: number;
  /** 注入进程启动时间读取（测试用）；默认走平台命令。 */
  readonly getProcessStartedAt?: (pid: number) => string | null;
  /** 注入退避等待（测试用）；默认同步等待。 */
  readonly sleep?: (ms: number) => void;
}

/**
 * 按数据文件夹拿单实例锁。拿不到锁时读地址文件：pid 还活着就是已有实例，把地址交回去；
 * 只有锁里的 pid 确实死了（上一趟崩了、被杀、或 pid 被复用）才清掉旧锁和旧地址再拿一次。
 * 锁文件读不出 pid（正在写、坏了）一律按已有实例处理，绝不删别人的锁。
 * 数据目录不可写、盘满、接管死锁一直失败时返回明确失败结果，不抛未处理异常。
 */
export function acquireSingleInstance(
  dataRoot: string,
  options: AcquireSingleInstanceOptions = {},
): SingleInstanceResult {
  const pid = options.pid ?? process.pid;
  const getStartedAt = options.getProcessStartedAt ?? readProcessStartedAt;
  const sleep = options.sleep ?? sleepSync;
  const lockFile = instanceLockPath(dataRoot);
  const addressFile = runtimeAddressPath(dataRoot);
  try {
    mkdirSync(dirname(lockFile), { recursive: true });
  } catch (error: unknown) {
    return failure(describeLockFailure((error as NodeJS.ErrnoException).code));
  }
  let renameAttempts = 0;
  for (;;) {
    const take = tryTakeLock(lockFile, pid);
    if (take.kind === 'error') {
      return failure(describeLockFailure(take.code));
    }
    if (take.kind === 'taken') {
      // 新拿到锁：锁是空的，地址文件只可能是上一趟硬崩留下的死地址，
      // 留着会让壳和换版按旧 pid、旧端口连到已经退掉的进程。删不掉只记日志，不挡启动。
      removeFile(addressFile, (error) =>
        log.warn('base:single-instance', `拿到锁时清不掉上一趟的旧地址文件：${String(error)}`),
      );
      return {
        kind: 'acquired',
        release: () => releaseLock(lockFile, pid, getStartedAt),
      };
    }
    const address = readRuntimeAddress(addressFile);
    const owner = readLockOwner(lockFile, getStartedAt);
    if (owner.kind !== 'dead') {
      // 'live' 是已有实例；'unknown' 是别人正拿着、还没把 pid 写进去，都不能抢。
      return { kind: 'busy', address };
    }
    // pid 确实死了：原子接管死锁；两个进程同时判死锁时只有一个挪得动。
    const claim = claimStaleLock(lockFile);
    if (claim.kind === 'error') {
      renameAttempts += 1;
      if (renameAttempts >= MAX_STALE_CLAIM_ATTEMPTS) {
        return failure(`接管死锁失败：${describeLockFailure(claim.code)}`);
      }
      sleep(STALE_CLAIM_BACKOFF_MS);
      continue;
    }
    renameAttempts = 0;
    if (claim.kind === 'claimed') {
      removeFile(addressFile);
    }
    // gone: 锁已被别人清掉，回到循环重判：要么拿到，要么 busy。
  }
}

/**
 * 拿锁的结果交给基座前先过一道：failed（数据目录不可写、盘满、接管死锁多次没成）要变成
 * 明确的错误，不能被当成拿到锁继续开库起服务——同一个数据文件夹真有活实例时会双写设置库。
 * acquired 和 busy 原样返回，由调用方按各自的路径处理。
 */
export function requireInstanceLock(
  result: SingleInstanceResult,
): Exclude<SingleInstanceResult, { readonly kind: 'failed' }> {
  if (result.kind === 'failed') {
    throw new AppError('instance-lock-failed', `拿单实例锁失败：${result.reason}`);
  }
  return result;
}
