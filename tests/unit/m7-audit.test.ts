import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { openStore } from '../../packages/store/src/index';
import {
  AUDIT_ENTRY_EVENT,
  type AuditEntryEvent,
  type AuditKind,
} from '../../packages/contracts/src/index';
import { createAuditWriter } from '../../apps/base/src/audit';

const migrationsDir = fileURLToPath(new URL('../../packages/store/migrations', import.meta.url));
const auditSourcePath = fileURLToPath(new URL('../../apps/base/src/audit.ts', import.meta.url));
const dirs: string[] = [];

afterEach(() => {
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

function harness() {
  const dir = mkdtempSync(join(tmpdir(), 'm7-audit-'));
  dirs.push(dir);
  const store = openStore(join(dir, 'audit.db'), migrationsDir);
  return { store, writer: createAuditWriter(store) };
}

function entry(
  kind: AuditKind,
  approvalId: string,
  payload: Record<string, unknown> = {},
  taskId = 'task-m7',
): AuditEntryEvent {
  return {
    type: AUDIT_ENTRY_EVENT,
    pluginId: 'approvals',
    taskId,
    approvalId,
    kind,
    actor: 'approvals',
    payload,
    at: Date.now(),
  };
}

describe('M7 append-only 审计', () => {
  it('唯一写入口只暴露 append 与两个只读查询', () => {
    const { store, writer } = harness();
    try {
      expect(Object.keys(writer).sort()).toEqual(['append', 'listAll', 'listByTask']);
      expect(Object.keys(store).sort()).toEqual(['close', 'db', 'path', 'restoreResult']);
    } finally {
      store.close();
    }
  });

  it('直接改写或移除审计记录会被触发器拒绝', () => {
    const { store, writer } = harness();
    try {
      const row = writer.append(entry('dispatch', ''));
      expect(() => store.db.prepare('DELETE FROM audit WHERE id = ?').run(row.id)).toThrow();
      expect(() =>
        store.db.prepare('UPDATE audit SET actor = ? WHERE id = ?').run('attacker', row.id),
      ).toThrow();
      expect(writer.listByTask('task-m7')).toHaveLength(1);
    } finally {
      store.close();
    }
  });

  it('按 task_id 串起派活、任务卡、批准、命令、路径、结果和闸门命中', () => {
    const { store, writer } = harness();
    try {
      const kinds: AuditKind[] = [
        'dispatch',
        'task_card',
        'approval',
        'command',
        'path',
        'result',
        'guard_hit',
      ];
      for (const kind of kinds) {
        writer.append(entry(kind, 'ap-m7', { kind }));
      }
      writer.append(entry('result', '', { taskId: 'other' }, 'task-other'));
      const chain = writer.listByTask('task-m7');
      expect(chain.map((row) => row.kind)).toEqual(kinds);
      expect(chain.every((row) => row.approvalId === 'ap-m7')).toBe(true);
      expect(writer.listAll()).toHaveLength(kinds.length + 1);
    } finally {
      store.close();
    }
  });

  it('审计源码里没有针对 audit 表的改写语句', () => {
    const source = readFileSync(auditSourcePath, 'utf8');
    expect(source).not.toMatch(/UPDATE\s+audit/i);
    expect(source).not.toMatch(/DELETE\s+FROM\s+audit/i);
  });
});
