import type { DatabaseSync, StatementSync } from 'node:sqlite';
import { AppError } from '@feng/contracts';

/**
 * 数据盘读写出错就停写：移动硬盘中途拔掉、盘满、变成只读时，SQLite 每条写都会再报一次错，
 * 接着往里写只会把库写坏。这里在库连接外包一层：头一次碰到「盘出了问题」的错就记下、通知一次，
 * 之后所有写（run、exec）直接拒掉不碰盘；读照常试，内存里已有的内容不受影响。
 * 停写后不自己恢复：等壳确认盘回来了，整个基座重拉，换一条新连接。
 */

/** SQLite 主错误码里说明盘出了问题的几种：只读、读写错、库坏了、盘满、打不开、不是库文件。 */
const DISK_FAULT_PRIMARY_CODES: ReadonlyMap<number, string> = new Map([
  [8, 'SQLITE_READONLY'],
  [10, 'SQLITE_IOERR'],
  [11, 'SQLITE_CORRUPT'],
  [13, 'SQLITE_FULL'],
  [14, 'SQLITE_CANTOPEN'],
  [26, 'SQLITE_NOTADB'],
]);

/** 系统层的同类错误：读写错、盘满、只读、设备没了。 */
const DISK_FAULT_SYSTEM_CODES: ReadonlySet<string> = new Set([
  'EIO',
  'ENOSPC',
  'EROFS',
  'ENODEV',
  'ENXIO',
]);

export interface DiskFault {
  /** SQLite 或系统给的错误码名，原样进日志。 */
  readonly code: string;
  /** 一句原因。 */
  readonly reason: string;
  readonly at: number;
}

function errorField(error: unknown, field: string): unknown {
  return typeof error === 'object' && error !== null
    ? (error as Record<string, unknown>)[field]
    : undefined;
}

/** 是盘出了问题就给出错误码名，不是（语法错、约束冲突、忙）给 null。 */
export function diskFaultCode(error: unknown): string | null {
  const errcode = errorField(error, 'errcode');
  if (typeof errcode === 'number') {
    // 扩展码低 8 位是主错误码，比如 778 = SQLITE_IOERR_WRITE。
    return DISK_FAULT_PRIMARY_CODES.get(errcode & 0xff) ?? null;
  }
  const code = errorField(error, 'code');
  return typeof code === 'string' && DISK_FAULT_SYSTEM_CODES.has(code) ? code : null;
}

export const STORE_HALTED_CODE = 'store-halted';

export interface WriteGuard {
  /** 停写以来的那次错；没停写给 null。 */
  readonly fault: () => DiskFault | null;
  /** 包一层库连接：类型不变，存储层各处照旧用。 */
  readonly wrap: (db: DatabaseSync) => DatabaseSync;
}

export interface WriteGuardOptions {
  /** 头一次停写时调一次；它自己抛错也不影响停写。 */
  readonly onFault?: (fault: DiskFault) => void;
  readonly now?: () => number;
}

/** 回滚从不写主库文件，停写后也放行，免得连接上挂着半截事务。 */
function isRollback(sql: string): boolean {
  return /^\s*ROLLBACK\b/i.test(sql);
}

export function createWriteGuard(options: WriteGuardOptions = {}): WriteGuard {
  const now = options.now ?? Date.now;
  let fault: DiskFault | null = null;

  function trip(error: unknown, code: string): void {
    if (fault !== null) {
      return;
    }
    const message = error instanceof Error ? error.message : String(error);
    fault = { code, reason: message, at: now() };
    try {
      options.onFault?.(fault);
    } catch {
      // 通知方自己出错（比如日志也写不进盘）不能把停写打断。
    }
  }

  function guarded<T>(work: () => T): T {
    try {
      return work();
    } catch (error: unknown) {
      const code = diskFaultCode(error);
      if (code !== null) {
        trip(error, code);
      }
      throw error;
    }
  }

  function refuseWhenHalted(): void {
    if (fault !== null) {
      throw new AppError(
        STORE_HALTED_CODE,
        `数据盘读写出错，已经停下写入，等盘回来再接着写（${fault.code}）`,
      );
    }
  }

  function wrapStatement(statement: StatementSync): StatementSync {
    return new Proxy(statement, {
      get(target, property) {
        const value: unknown = Reflect.get(target, property);
        if (typeof value !== 'function') {
          return value;
        }
        const method = value as (...args: unknown[]) => unknown;
        if (property === 'run') {
          return (...args: unknown[]) => {
            refuseWhenHalted();
            return guarded(() => method.apply(target, args));
          };
        }
        if (property === 'get' || property === 'all' || property === 'iterate') {
          return (...args: unknown[]) => guarded(() => method.apply(target, args));
        }
        return method.bind(target);
      },
    });
  }

  function wrap(db: DatabaseSync): DatabaseSync {
    return new Proxy(db, {
      get(target, property) {
        const value: unknown = Reflect.get(target, property);
        if (typeof value !== 'function') {
          return value;
        }
        const method = value as (...args: unknown[]) => unknown;
        if (property === 'prepare') {
          return (...args: unknown[]) =>
            wrapStatement(guarded(() => method.apply(target, args) as StatementSync));
        }
        if (property === 'exec') {
          return (...args: unknown[]) => {
            const statement = args[0];
            // 只放行 ROLLBACK：别的语句（包括不是字符串的）在停写时一律拒绝。
            if (typeof statement !== 'string' || !isRollback(statement)) {
              refuseWhenHalted();
            }
            return guarded(() => method.apply(target, args));
          };
        }
        return method.bind(target);
      },
    });
  }

  return { fault: () => fault, wrap };
}
