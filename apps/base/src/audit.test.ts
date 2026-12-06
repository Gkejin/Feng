import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Store } from '@feng/store';
import { AUDIT_ENTRY_EVENT, type AuditEntryEvent, type AuditKind } from '@feng/contracts';
import { openStore } from '../../../packages/store/src/index';
import { createAuditWriter } from './audit';

const migrationsDir = fileURLToPath(new URL('../../../packages/store/migrations', import.meta.url));
const UPDATE_TRIGGER =
  "CREATE TRIGGER audit_no_update BEFORE UPDATE ON audit BEGIN SELECT RAISE(ABORT, 'audit is append-only'); END;";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

function entry(kind: AuditKind = 'dispatch'): AuditEntryEvent {
  return {
    type: AUDIT_ENTRY_EVENT,
    pluginId: 'test-plugin',
    taskId: 'task-audit-fail',
    approvalId: 'ap-audit-fail',
    kind,
    actor: 'tester',
    payload: { note: 'x' },
    at: 1700000000000,
  };
}

function fakeLog() {
  return { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
}

function realHarness() {
  const dir = mkdtempSync(join(tmpdir(), 'audit-fail-'));
  dirs.push(dir);
  const store = openStore(join(dir, 'audit.db'), migrationsDir);
  const logger = fakeLog();
  return { store, logger, writer: createAuditWriter(store, logger) };
}

/**
 * 假 db：INSERT 的 run 按队列抛错或放行；其余语句返回空/默认值。
 * 用来精确命中「insert 抛错」和「失败后续写」两条路径，不依赖真实 SQLite 约束。
 */
function fakeStore(insertRuns: (() => void)[]): Store {
  let insertCount = 0;
  const db = {
    prepare(sql: string) {
      if (sql.startsWith('INSERT INTO audit')) {
        return {
          run: () => {
            const run = insertRuns[insertCount];
            insertCount += 1;
            if (run !== undefined) run();
          },
        };
      }
      if (sql.includes('ORDER BY id DESC LIMIT 2')) {
        return { all: () => [] };
      }
      if (sql.includes('sqlite_sequence')) {
        return { get: () => ({ seq: 0 }) };
      }
      if (sql.includes('MAX(id)')) {
        return { get: () => ({ max_id: 0 }) };
      }
      if (sql.includes('FROM audit WHERE id = ?')) {
        return {
          get: () => ({
            id: 1,
            task_id: 'task-audit-fail',
            approval_id: 'ap-audit-fail',
            kind: 'dispatch',
            actor: 'tester',
            payload: '{"note":"x"}',
            created_at: 1700000000000,
          }),
        };
      }
      return { all: () => [], get: () => undefined };
    },
  };
  return { db } as unknown as Store;
}

describe('audit.append 写失败不抛进事件回调', () => {
  it('insert 抛错时 append 不抛、返回失败结果并记下原因和事件类型', () => {
    const logger = fakeLog();
    const writer = createAuditWriter(
      fakeStore([
        () => {
          throw new Error('database is locked');
        },
      ]),
      logger,
    );

    let result: ReturnType<typeof writer.append> | undefined;
    expect(() => {
      result = writer.append(entry('dispatch'));
    }).not.toThrow();
    expect(result?.ok).toBe(false);
    expect(result?.id).toBe(-1);
    const message = String(logger.error.mock.calls[0]?.[1]);
    expect(message).toContain('database is locked');
    expect(message).toContain('dispatch');
  });

  it('哈希链断裂时 append 不抛、返回失败结果，库里不新增记录', () => {
    const { store, logger, writer } = realHarness();
    try {
      expect(writer.append(entry('dispatch')).ok).toBe(true);
      store.db.exec('DROP TRIGGER audit_no_update');
      store.db.prepare('UPDATE audit SET row_hash = ? WHERE id = ?').run('f'.repeat(64), 1);
      store.db.exec(UPDATE_TRIGGER);

      let result: ReturnType<typeof writer.append> | undefined;
      expect(() => {
        result = writer.append(entry('result'));
      }).not.toThrow();
      expect(result?.ok).toBe(false);
      expect(writer.listAll()).toHaveLength(1);
      const message = String(logger.error.mock.calls[0]?.[1]);
      expect(message).toContain('audit-chain-broken');
    } finally {
      store.close();
    }
  });

  it('一次写失败后，后续 append 仍能成功写入', () => {
    const writer = createAuditWriter(
      fakeStore([
        () => {
          throw new Error('disk full');
        },
        () => undefined,
      ]),
      fakeLog(),
    );

    expect(writer.append(entry('dispatch')).ok).toBe(false);
    expect(writer.append(entry('result')).ok).toBe(true);
  });
});
