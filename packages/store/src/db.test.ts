import {
  copyFileSync,
  mkdtempSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Worker } from 'node:worker_threads';
import { afterEach, describe, expect, it } from 'vitest';
import { AppError } from '@feng/contracts';
import { openStore as openStoreFromPackage } from './index';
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
});
