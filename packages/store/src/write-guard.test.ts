import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { openStore } from './db';
import { createWriteGuard, diskFaultCode, STORE_HALTED_CODE, type DiskFault } from './write-guard';

const migrationsDir = fileURLToPath(new URL('../migrations', import.meta.url));

function sqliteError(errcode: number, message: string): Error {
  return Object.assign(new Error(message), { code: 'ERR_SQLITE_ERROR', errcode });
}

/** 假连接：run 和 exec 按开关抛「盘读写出错」，记下实际碰盘的次数。 */
function fakeDb(state: { failWrites: boolean; runs: number; execs: string[]; reads: number }) {
  const statement = {
    sourceSQL: 'INSERT INTO t VALUES (?)',
    run: () => {
      state.runs += 1;
      if (state.failWrites) {
        throw sqliteError(778, 'disk I/O error');
      }
      return { changes: 1, lastInsertRowid: 1 };
    },
    get: () => {
      state.reads += 1;
      return { value: 1 };
    },
    all: () => {
      state.reads += 1;
      return [];
    },
  };
  return {
    prepare: () => statement,
    exec: (sql: string) => {
      state.execs.push(sql);
      if (state.failWrites && !/^ROLLBACK/i.test(sql)) {
        throw sqliteError(10, 'disk I/O error');
      }
    },
    close: () => undefined,
    isOpen: true,
  } as unknown as DatabaseSync;
}

describe('diskFaultCode', () => {
  it('认得出 SQLite 的盘错误，扩展码按主错误码算', () => {
    expect(diskFaultCode(sqliteError(778, 'x'))).toBe('SQLITE_IOERR');
    expect(diskFaultCode(sqliteError(13, 'x'))).toBe('SQLITE_FULL');
    expect(diskFaultCode(sqliteError(14, 'x'))).toBe('SQLITE_CANTOPEN');
    expect(diskFaultCode(sqliteError(8, 'x'))).toBe('SQLITE_READONLY');
  });

  it('认得出系统层的同类错误', () => {
    expect(diskFaultCode(Object.assign(new Error('x'), { code: 'EIO' }))).toBe('EIO');
    expect(diskFaultCode(Object.assign(new Error('x'), { code: 'ENOSPC' }))).toBe('ENOSPC');
  });

  it('语法错、约束冲突、忙、普通错误都不算', () => {
    expect(diskFaultCode(sqliteError(1, 'syntax'))).toBeNull();
    expect(diskFaultCode(sqliteError(19, 'constraint'))).toBeNull();
    expect(diskFaultCode(sqliteError(5, 'busy'))).toBeNull();
    expect(diskFaultCode(new Error('x'))).toBeNull();
    expect(diskFaultCode(Object.assign(new Error('x'), { code: 'ENOENT' }))).toBeNull();
    expect(diskFaultCode(null)).toBeNull();
  });
});

describe('createWriteGuard', () => {
  it('头一次盘错误就停写、只通知一次，之后的写不再碰盘', () => {
    const state = { failWrites: true, runs: 0, execs: [] as string[], reads: 0 };
    const onFault = vi.fn<(fault: DiskFault) => void>();
    const guard = createWriteGuard({ onFault, now: () => 42 });
    const db = guard.wrap(fakeDb(state));
    const insert = db.prepare('INSERT INTO t VALUES (?)');

    expect(() => insert.run(1)).toThrow('disk I/O error');
    expect(guard.fault()).toEqual({ code: 'SQLITE_IOERR', reason: 'disk I/O error', at: 42 });
    expect(onFault).toHaveBeenCalledTimes(1);

    expect(() => insert.run(2)).toThrow(expect.objectContaining({ code: STORE_HALTED_CODE }));
    expect(() => db.exec('UPDATE t SET v = 1')).toThrow(
      expect.objectContaining({ code: STORE_HALTED_CODE }),
    );
    expect(state.runs).toBe(1);
    expect(state.execs).toEqual([]);
    expect(onFault).toHaveBeenCalledTimes(1);
  });

  it('停写后读照常试，回滚照样放行', () => {
    const state = { failWrites: true, runs: 0, execs: [] as string[], reads: 0 };
    const guard = createWriteGuard();
    const db = guard.wrap(fakeDb(state));
    expect(() => db.exec('BEGIN')).toThrow('disk I/O error');
    expect(guard.fault()?.code).toBe('SQLITE_IOERR');

    const select = db.prepare('SELECT 1');
    expect(select.get()).toEqual({ value: 1 });
    expect(select.all()).toEqual([]);
    expect(state.reads).toBe(2);
    expect(() => db.exec('ROLLBACK')).not.toThrow();
    expect(state.execs).toEqual(['BEGIN', 'ROLLBACK']);
    expect(select.sourceSQL).toBe('INSERT INTO t VALUES (?)');
  });

  it('不是盘的问题不停写', () => {
    const guard = createWriteGuard();
    const db = guard.wrap({
      prepare: () => ({
        run: () => {
          throw sqliteError(19, 'UNIQUE constraint failed');
        },
      }),
      exec: () => undefined,
    } as unknown as DatabaseSync);
    expect(() => db.prepare('INSERT').run()).toThrow('UNIQUE');
    expect(guard.fault()).toBeNull();
    expect(() => db.exec('UPDATE t SET v = 1')).not.toThrow();
  });

  it('通知方自己出错也照样停写', () => {
    const state = { failWrites: true, runs: 0, execs: [] as string[], reads: 0 };
    const guard = createWriteGuard({
      onFault: () => {
        throw new Error('日志也写不进去');
      },
    });
    const db = guard.wrap(fakeDb(state));
    expect(() => db.prepare('INSERT').run()).toThrow('disk I/O error');
    expect(guard.fault()).not.toBeNull();
  });
});

describe('openStore 接上停写守卫', () => {
  const dirs: string[] = [];
  afterEach(() => {
    for (const dir of dirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('正常读写不受影响，连接关掉后再用照常报错', () => {
    const dir = mkdtempSync(
      join(tmpdir(), `pa-${process.env['FENG_TEST_RUN_MARKER'] ?? ''}guard-`),
    );
    dirs.push(dir);
    const onDiskFault = vi.fn();
    const store = openStore(join(dir, 'settings.db'), migrationsDir, { onDiskFault });
    store.db.exec('CREATE TABLE IF NOT EXISTS probe (v INTEGER)');
    store.db.prepare('INSERT INTO probe (v) VALUES (?)').run(7);
    expect(store.db.prepare('SELECT v FROM probe').get()).toEqual({ v: 7 });
    store.close();
    expect(() => store.db.prepare('SELECT 1').get()).toThrow();
    expect(onDiskFault).not.toHaveBeenCalled();
  });
});
