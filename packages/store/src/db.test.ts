import { spawn } from 'node:child_process';
import {
  copyFileSync,
  existsSync,
  mkdtempSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { Worker } from 'node:worker_threads';
import { afterEach, describe, expect, it } from 'vitest';
import { AppError } from '@feng/contracts';
import { backupDatabase, openStore as openStoreFromPackage } from './index';
import { latestMigrationVersion, openStore } from './db';

const migrationsDir = fileURLToPath(new URL('../migrations', import.meta.url));
const temporaryDirs: string[] = [];

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'store-test-'));
  temporaryDirs.push(dir);
  return dir;
}

function dbPath(dir: string): string {
  return join(dir, 'settings.db');
}

afterEach(() => {
  for (const dir of temporaryDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe('openStore', () => {
  it('包入口导出的就是这一个 openStore', () => {
    expect(openStoreFromPackage).toBe(openStore);
  });

  it('打开即切 WAL 并开外键，读回确认', () => {
    const dir = tempDir();
    const store = openStore(dbPath(dir), migrationsDir);
    try {
      expect(store.db.prepare('PRAGMA journal_mode').get()).toEqual({ journal_mode: 'wal' });
      expect(store.db.prepare('PRAGMA foreign_keys').get()).toEqual({ foreign_keys: 1 });
      expect(store.db.prepare('PRAGMA busy_timeout').get()).toEqual({ timeout: 5000 });
    } finally {
      store.close();
    }
  });

  it('quick_check 开跑时 busy_timeout 已经是 5000，别的进程占着锁时这一读会等', () => {
    const dir = tempDir();
    // 开库第一步就是 quick_check，这时还没走到 applyPragmas：busy_timeout 得排在它前面设好，
    // 否则别的进程正切 WAL 或跑迁移时，这一读等 0 毫秒就报 database is locked。
    const prototype = DatabaseSync.prototype as unknown as {
      prepare(sql: string, ...rest: unknown[]): { get(): unknown };
    };
    const originalPrepare = Reflect.get(DatabaseSync.prototype, 'prepare') as (
      this: DatabaseSync,
      sql: string,
      ...rest: unknown[]
    ) => { get(): unknown };
    const seen: unknown[] = [];
    prototype.prepare = function (this: DatabaseSync, sql: string, ...rest: unknown[]) {
      if (/quick_check/i.test(sql)) {
        seen.push(originalPrepare.call(this, 'PRAGMA busy_timeout').get());
      }
      return originalPrepare.call(this, sql, ...rest);
    };
    let rowCount: unknown;
    try {
      const store = openStore(dbPath(dir), migrationsDir);
      try {
        rowCount = store.db.prepare('SELECT COUNT(*) AS n FROM settings').get();
      } finally {
        store.close();
      }
    } finally {
      prototype.prepare = originalPrepare;
    }
    expect(rowCount, '开库本身要成功').toEqual({ n: 0 });
    expect(seen, 'quick_check 执行时 busy_timeout 必须已经是 5000').toEqual([{ timeout: 5000 }]);
  });

  it('跑完迁移，user_version 与表结构就位', () => {
    const dir = tempDir();
    const store = openStore(dbPath(dir), migrationsDir);
    try {
      expect(store.db.prepare('PRAGMA user_version').get()).toEqual({
        user_version: latestMigrationVersion(migrationsDir),
      });
      const tables = store.db
        .prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name")
        .all()
        .map((row) => (row as { name: string }).name);
      expect(tables).toContain('settings');
      expect(tables).toContain('settings_snapshot');
      expect(tables).toContain('store_meta');
      expect(tables).toContain('approvals');
      expect(tables).toContain('audit');
      expect(tables).toContain('worktrees');
      expect(tables).toContain('schedules');
    } finally {
      store.close();
    }
  });

  it('全新数据目录从头跑完全部迁移，007 的审计链结构就位', () => {
    const dir = tempDir();
    const freshRoot = join(dir, '全新数据目录');
    mkdirSync(freshRoot, { recursive: true });
    const store = openStore(dbPath(freshRoot), migrationsDir);
    try {
      expect(store.db.prepare('PRAGMA user_version').get()).toEqual({
        user_version: latestMigrationVersion(migrationsDir),
      });
      const auditColumns = store.db
        .prepare('PRAGMA table_info(audit)')
        .all()
        .map((row) => (row as { name: string }).name);
      expect(auditColumns).toContain('prev_hash');
      expect(auditColumns).toContain('row_hash');
      const triggers = store.db
        .prepare("SELECT name FROM sqlite_master WHERE type = 'trigger' ORDER BY name")
        .all()
        .map((row) => (row as { name: string }).name);
      expect(triggers).toContain('audit_no_update');
      expect(triggers).toContain('audit_no_delete');
    } finally {
      store.close();
    }
  });

  it('已有审计记录从 006 升到 007：哈希补齐、触发器建回', () => {
    const dir = tempDir();
    const onlySix = join(dir, 'migrations-006');
    mkdirSync(onlySix, { recursive: true });
    for (const name of readdirSync(migrationsDir).filter((item) =>
      /^00[1-6]-[\w-]*\.sql$/.test(item),
    )) {
      copyFileSync(join(migrationsDir, name), join(onlySix, name));
    }

    const oldStore = openStore(dbPath(dir), onlySix);
    try {
      const insert = oldStore.db.prepare(
        'INSERT INTO audit(task_id, approval_id, kind, actor, payload, created_at) VALUES(?,?,?,?,?,?)',
      );
      insert.run('task-1', '', 'test', 'tester', '{"n":1}', 1);
      insert.run('task-2', '', 'test', 'tester', '{"n":2}', 2);
    } finally {
      oldStore.close();
    }

    const store = openStore(dbPath(dir), migrationsDir);
    try {
      const rows = store.db
        .prepare('SELECT id, prev_hash, row_hash FROM audit ORDER BY id')
        .all() as { id: number; prev_hash: string; row_hash: string }[];
      expect(rows).toHaveLength(2);
      expect(rows[0]?.prev_hash).toBe('0'.repeat(64));
      expect(rows[0]?.row_hash).toMatch(/^[0-9a-f]{64}$/);
      expect(rows[1]?.prev_hash).toBe(rows[0]?.row_hash);
      expect(rows[1]?.row_hash).toMatch(/^[0-9a-f]{64}$/);
    } finally {
      store.close();
    }
  });

  it('另一连接已提交 007 时，本次拿锁后复核版本，不重复执行', async () => {
    const dir = tempDir();
    const onlySix = join(dir, 'migrations-006');
    mkdirSync(onlySix, { recursive: true });
    for (const name of readdirSync(migrationsDir).filter((item) =>
      /^00[1-6]-[\w-]*\.sql$/.test(item),
    )) {
      copyFileSync(join(migrationsDir, name), join(onlySix, name));
    }
    const seeded = openStore(dbPath(dir), onlySix);
    seeded.close();

    const workerCode = `
      const { parentPort, workerData } = require('node:worker_threads');
      const { DatabaseSync } = require('node:sqlite');
      const { auditRowHash } = require(workerData.chainPath);
      const db = new DatabaseSync(workerData.dbPath);
      const text = (args, index) => {
        const value = args[index];
        if (typeof value === 'string') return value;
        if (typeof value === 'number' || typeof value === 'bigint') return String(value);
        return '';
      };
      db.function('audit_row_hash', { deterministic: true, varargs: true }, (...args) =>
        auditRowHash({
          prevHash: text(args, 0),
          id: Number(args[1]),
          createdAt: Number(args[2]),
          taskId: text(args, 3),
          approvalId: text(args, 4),
          kind: text(args, 5),
          actor: text(args, 6),
          payload: text(args, 7),
        }),
      );
      db.exec('PRAGMA busy_timeout = 5000;');
      db.exec('BEGIN IMMEDIATE');
      db.exec(workerData.sql);
      db.exec('PRAGMA user_version = 7');
      parentPort.postMessage('locked');
      setTimeout(() => {
        db.exec('COMMIT');
        db.close();
        parentPort.postMessage('committed');
      }, 500);
    `;
    const worker = new Worker(workerCode, {
      eval: true,
      workerData: {
        dbPath: dbPath(dir),
        sql: readFileSync(join(migrationsDir, '007-audit-chain.sql'), 'utf8'),
        chainPath: fileURLToPath(new URL('../audit-chain.cjs', import.meta.url)),
      },
    });
    try {
      await new Promise<void>((resolve, reject) => {
        worker.once('message', (message: unknown) => {
          if (message === 'locked') {
            resolve();
          }
        });
        worker.once('error', reject);
      });

      const store = openStore(dbPath(dir), migrationsDir);
      try {
        expect(store.db.prepare('PRAGMA user_version').get()).toEqual({
          user_version: latestMigrationVersion(migrationsDir),
        });
      } finally {
        store.close();
      }
    } finally {
      await worker.terminate();
    }
  });

  it('迁移幂等：再开一次不重跑，表还在、数据不丢', () => {
    const dir = tempDir();
    const first = openStore(dbPath(dir), migrationsDir);
    first.db
      .prepare(
        'INSERT INTO settings(key, value, default_value_at_version, updated_at) VALUES(?,?,?,?)',
      )
      .run('theme', 'dark', 'v1', 1);
    first.close();

    const second = openStore(dbPath(dir), migrationsDir);
    try {
      expect(second.db.prepare('PRAGMA user_version').get()).toEqual({
        user_version: latestMigrationVersion(migrationsDir),
      });
      const row = second.db.prepare('SELECT value FROM settings WHERE key = ?').get('theme');
      expect(row).toEqual({ value: 'dark' });
    } finally {
      second.close();
    }
  });

  it('外键真的在拦：插孤儿行报错', () => {
    const dir = tempDir();
    const store = openStore(dbPath(dir), migrationsDir);
    try {
      store.db.exec(
        'CREATE TABLE parent(id INTEGER PRIMARY KEY) STRICT; CREATE TABLE child(id INTEGER PRIMARY KEY, parent_id INTEGER NOT NULL REFERENCES parent(id)) STRICT;',
      );
      expect(() =>
        store.db.prepare('INSERT INTO child(id, parent_id) VALUES(1, ?)').run(99),
      ).toThrow();
    } finally {
      store.close();
    }
  });

  it('迁移脚本坏掉时抛 AppError，说清是哪个文件', () => {
    const dir = tempDir();
    const broken = join(dir, 'migrations');
    mkdirSync(broken, { recursive: true });
    writeFileSync(join(broken, '001-init.sql'), 'CREATE TABLE ok(k TEXT) STRICT;\n', 'utf8');
    writeFileSync(join(broken, '002-broken.sql'), 'THIS IS NOT SQL;\n', 'utf8');

    let thrown: unknown;
    try {
      openStore(dbPath(dir), broken);
    } catch (error: unknown) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(AppError);
    expect((thrown as AppError).code).toBe('store-migration-failed');
    expect((thrown as AppError).message).toContain('002-broken.sql');
    expect((thrown as AppError).message).toContain('syntax error');
    expect((thrown as AppError).cause).toBeInstanceOf(Error);
  });

  it('关掉之后不再接受写入', () => {
    const dir = tempDir();
    const store = openStore(dbPath(dir), migrationsDir);
    store.close();
    expect(() => store.db.prepare('SELECT 1').get()).toThrow();
  });

  it('主库文件丢了：开库前从备份恢复，设置值还在', () => {
    const dir = tempDir();
    const backupDir = join(dir, '备份');
    const first = openStore(dbPath(dir), migrationsDir, { backupDir });
    first.db
      .prepare(
        'INSERT INTO settings(key, value, default_value_at_version, updated_at) VALUES(?,?,?,?)',
      )
      .run('theme', 'dark', 'v1', 1);
    first.close();

    const backedUp = openStore(dbPath(dir), migrationsDir, { backupDir });
    const backup = backupDatabase(backedUp.db, backupDir);
    expect(backup.ok).toBe(true);
    backedUp.close();

    // 主库连同 WAL/SHM 一起没了：SQLite 会把这当成全新库建出来。
    rmSync(dbPath(dir), { force: true });
    rmSync(dbPath(dir) + '-wal', { force: true });
    rmSync(dbPath(dir) + '-shm', { force: true });
    expect(existsSync(dbPath(dir))).toBe(false);

    const reopened = openStore(dbPath(dir), migrationsDir, { backupDir });
    try {
      expect(reopened.db.prepare('SELECT value FROM settings WHERE key = ?').get('theme')).toEqual({
        value: 'dark',
      });
      expect(reopened.restoreResult).not.toBeNull();
      expect(reopened.restoreResult?.restoredFrom).toBe(backup.ok ? backup.path : '');
    } finally {
      reopened.close();
    }
  });

  it('主库文件被截成 0 字节：开库前从备份恢复，设置值还在', () => {
    const dir = tempDir();
    const backupDir = join(dir, '备份');
    const first = openStore(dbPath(dir), migrationsDir, { backupDir });
    first.db
      .prepare(
        'INSERT INTO settings(key, value, default_value_at_version, updated_at) VALUES(?,?,?,?)',
      )
      .run('theme', 'dark', 'v1', 1);
    first.close();

    const backedUp = openStore(dbPath(dir), migrationsDir, { backupDir });
    const backup = backupDatabase(backedUp.db, backupDir);
    expect(backup.ok).toBe(true);
    backedUp.close();

    writeFileSync(dbPath(dir), '');
    rmSync(dbPath(dir) + '-wal', { force: true });
    rmSync(dbPath(dir) + '-shm', { force: true });
    expect(statSync(dbPath(dir)).size).toBe(0);

    const reopened = openStore(dbPath(dir), migrationsDir, { backupDir });
    try {
      expect(reopened.db.prepare('SELECT value FROM settings WHERE key = ?').get('theme')).toEqual({
        value: 'dark',
      });
      expect(reopened.restoreResult).not.toBeNull();
      expect(reopened.restoreResult?.restoredFrom).toBe(backup.ok ? backup.path : '');
    } finally {
      reopened.close();
    }
  });

  it('迁移目录不对时不碰好库：原样抛错、不改名、不拿旧备份覆盖', () => {
    const dir = tempDir();
    const backupDir = join(dir, '备份');
    const first = openStore(dbPath(dir), migrationsDir, { backupDir });
    first.db
      .prepare(
        'INSERT INTO settings(key, value, default_value_at_version, updated_at) VALUES(?,?,?,?)',
      )
      .run('theme', 'dark', 'v1', 1);
    first.close();

    const backedUp = openStore(dbPath(dir), migrationsDir, { backupDir });
    const backup = backupDatabase(backedUp.db, backupDir);
    expect(backup.ok).toBe(true);
    backedUp.close();

    // 备份后再改主库：一旦被旧备份覆盖，就能从值上看出来。
    const kept = openStore(dbPath(dir), migrationsDir, { backupDir });
    kept.db.prepare('UPDATE settings SET value = ? WHERE key = ?').run('light', 'theme');
    kept.close();

    const missing = join(dir, '迁移目录不存在');
    expect(existsSync(missing)).toBe(false);
    let thrown: unknown;
    try {
      openStore(dbPath(dir), missing, { backupDir });
    } catch (error: unknown) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(AppError);
    expect((thrown as AppError).code).toBe('store-migrations-missing');
    expect((thrown as AppError).message).toContain(missing);
    expect(
      readdirSync(dir).filter((name) => name.includes('.损坏-')),
      '非损坏错误不能把好库改名留档',
    ).toEqual([]);

    const after = openStore(dbPath(dir), migrationsDir, { backupDir });
    try {
      expect(after.restoreResult).toBeNull();
      expect(after.db.prepare('SELECT value FROM settings WHERE key = ?').get('theme')).toEqual({
        value: 'light',
      });
    } finally {
      after.close();
    }
  });

  it('真的损坏的文件仍从备份恢复，设置值还在', () => {
    const dir = tempDir();
    const backupDir = join(dir, '备份');
    const first = openStore(dbPath(dir), migrationsDir, { backupDir });
    first.db
      .prepare(
        'INSERT INTO settings(key, value, default_value_at_version, updated_at) VALUES(?,?,?,?)',
      )
      .run('theme', 'dark', 'v1', 1);
    first.close();

    const backedUp = openStore(dbPath(dir), migrationsDir, { backupDir });
    const backup = backupDatabase(backedUp.db, backupDir);
    expect(backup.ok).toBe(true);
    backedUp.close();

    writeFileSync(dbPath(dir), '这不是 SQLite 数据库文件\n');
    rmSync(dbPath(dir) + '-wal', { force: true });
    rmSync(dbPath(dir) + '-shm', { force: true });

    const reopened = openStore(dbPath(dir), migrationsDir, { backupDir });
    try {
      expect(reopened.db.prepare('SELECT value FROM settings WHERE key = ?').get('theme')).toEqual({
        value: 'dark',
      });
      expect(reopened.restoreResult).not.toBeNull();
      expect(reopened.restoreResult?.restoredFrom).toBe(backup.ok ? backup.path : '');
      expect(
        readdirSync(dir).filter((name) => name.includes('.损坏-')),
        '真坏库要留档',
      ).not.toEqual([]);
    } finally {
      reopened.close();
    }
  });

  it('第一次启动没有备份：照旧建新库，restoreResult 为 null', () => {
    const dir = tempDir();
    const backupDir = join(dir, '备份');
    expect(existsSync(dbPath(dir))).toBe(false);
    expect(existsSync(backupDir)).toBe(false);

    const store = openStore(dbPath(dir), migrationsDir, { backupDir });
    try {
      expect(store.restoreResult).toBeNull();
      expect(store.db.prepare('PRAGMA user_version').get()).toEqual({
        user_version: latestMigrationVersion(migrationsDir),
      });
      expect(store.db.prepare('SELECT COUNT(*) AS n FROM settings').get()).toEqual({ n: 0 });
      expect(existsSync(dbPath(dir))).toBe(true);
    } finally {
      store.close();
    }
  });
});

/** 三个命令行会话同一瞬间开同一个库：开库源码从本包 src 加载，切 WAL 前的锁竞争才会被真实复现。 */
const concurrentOpenChild = String.raw`
import { registerHooks, stripTypeScriptTypes } from 'node:module';
import { existsSync, readFileSync, writeFileSync, writeSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';

// 回话用同步写：Windows 上管道是异步的，退出前没写出去的话会丢，父进程只看到一句没说。
const say = (text) => writeSync(1, text);

// 子进程开的是本包源码，不是 dist：CI 上测试先于构建，dist 未必存在。
const [dbFile, migrationsDir, dbTsPath, contractsTsPath, readyFile, startFile, rowKey] =
  process.argv.slice(2);
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === '@feng/contracts') {
      return { url: pathToFileURL(contractsTsPath).href, shortCircuit: true };
    }
    try {
      return nextResolve(specifier, context);
    } catch (error) {
      if (specifier.startsWith('.') && specifier.endsWith('.js')) {
        return nextResolve(specifier.slice(0, -3) + '.ts', context);
      }
      if (specifier.startsWith('.') && !/\\.[a-z]+$/i.test(specifier)) {
        return nextResolve(specifier + '.ts', context);
      }
      throw error;
    }
  },
  load(url, context, nextLoad) {
    if (url.startsWith('file:') && url.endsWith('.ts')) {
      const source = readFileSync(fileURLToPath(url), 'utf8');
      return {
        format: 'module',
        source: stripTypeScriptTypes(source, { mode: 'strip' }),
        shortCircuit: true,
      };
    }
    return nextLoad(url, context);
  },
});

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const { openStore } = await import(pathToFileURL(dbTsPath).href);
// 三个进程都加载完源码再一起开库，模拟同一秒起三个命令行会话。
// 父进程等三个都准备好才发开始信号，这里只等那个信号；上限只防父进程没了一直挂着，
// 比单条测试的时限还长，不和父进程的等待赛跑（原先两边各数 20 秒，忙机器上会对不上）。
writeFileSync(readyFile, 'ready');
const deadline = Date.now() + 150_000;
while (!existsSync(startFile)) {
  if (Date.now() > deadline) {
    say('TIMEOUT');
    process.exit(3);
  }
  await sleep(1);
}
try {
  const store = openStore(dbFile, migrationsDir);
  store.db
    .prepare('INSERT INTO settings(key, value, default_value_at_version, updated_at) VALUES(?,?,?,?)')
    .run(rowKey, 'v', 'v1', Date.now());
  store.close();
  say('OK');
} catch (error) {
  say('ERR ' + (error && error.code) + ' ' + (error && error.message));
  process.exitCode = 1;
}
`;

const dbTsPath = fileURLToPath(new URL('./db.ts', import.meta.url));
const contractsTsPath = fileURLToPath(new URL('../../contracts/src/index.ts', import.meta.url));

async function openFromThreeProcesses(
  dbFile: string,
  round: number,
  scriptPath: string,
): Promise<string[]> {
  const dir = dirname(dbFile);
  const startFile = join(dir, 'go');
  const readyFiles = [0, 1, 2].map((index) => join(dir, `ready-${index}`));
  const children = readyFiles.map(
    (readyFile, index) =>
      new Promise<{ readyFile: string; output: string; exit: string }>((resolve) => {
        const child = spawn(
          process.execPath,
          [
            '--disable-warning=ExperimentalWarning',
            scriptPath,
            dbFile,
            migrationsDir,
            dbTsPath,
            contractsTsPath,
            readyFile,
            startFile,
            `k${round}-${index}`,
          ],
          { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true },
        );
        let output = '';
        child.stdout?.setEncoding('utf8');
        child.stderr?.setEncoding('utf8');
        child.stdout?.on('data', (chunk: string) => (output += chunk));
        child.stderr?.on('data', (chunk: string) => (output += chunk));
        // 子进程一句没说就退了（崩溃、被杀）时，靠退出码和信号认出是哪种。
        child.on('close', (code, signal) =>
          resolve({
            readyFile,
            output: output.trim(),
            exit: `退出码 ${String(code)} 信号 ${String(signal)}`,
          }),
        );
      }),
  );
  // 等三个都加载完再一起放行，不按秒数放：原先数到 20 秒硬放，和子进程自己数的 20 秒在忙机器上赛跑。
  // 有子进程没准备好就退了（加载出错），它的 close 先到，不必再等它。
  let exited = 0;
  for (const child of children) void child.then(() => (exited += 1));
  while (!readyFiles.every((file) => existsSync(file)) && exited === 0) {
    await new Promise((resolve) => setTimeout(resolve, 2));
  }
  writeFileSync(startFile, 'go');
  const results = await Promise.all(children);
  return results
    .filter((item) => item.output !== 'OK')
    .map((item) => `${item.output.slice(0, 200)}（${item.exit}）`);
}

describe('几个进程同时开任务库', () => {
  it('三个进程同时开同一个库并各写一行，连跑 50 次都不撞锁', async () => {
    const scriptDir = tempDir();
    const scriptPath = join(scriptDir, 'concurrent-open.mjs');
    writeFileSync(scriptPath, concurrentOpenChild, 'utf8');

    const failures: string[] = [];
    for (let round = 1; round <= 50; round += 1) {
      const dir = tempDir();
      const path = dbPath(dir);
      const bad = await openFromThreeProcesses(path, round, scriptPath);
      if (bad.length > 0) {
        failures.push(`第 ${round} 轮：${bad.join(' | ')}`);
      }
      const store = openStore(path, migrationsDir);
      try {
        const row = store.db.prepare('SELECT COUNT(*) AS n FROM settings').get() as { n: number };
        if (row.n !== 3) failures.push('第 ' + round + ' 轮只写入 ' + row.n + ' 行');
      } finally {
        store.close();
      }
    }
    expect(failures, '三个进程不能报 database is locked').toEqual([]);
  }, 180_000);
});
