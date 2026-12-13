import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  chmodSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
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
import { copyTree } from '../../scripts/copy-tree.mjs';

const repoRoot = fileURLToPath(new URL('../../', import.meta.url));
const migrationsDir = join(repoRoot, 'packages/store/migrations');
const verifyScript = join(repoRoot, 'scripts/audit-verify.mjs');
const exportScript = join(repoRoot, 'scripts/audit-export.mjs');

const UPDATE_TRIGGER =
  "CREATE TRIGGER audit_no_update BEFORE UPDATE ON audit BEGIN SELECT RAISE(ABORT, 'audit is append-only'); END;";
const DELETE_TRIGGER =
  "CREATE TRIGGER audit_no_delete BEFORE DELETE ON audit BEGIN SELECT RAISE(ABORT, 'audit is append-only'); END;";

interface Row {
  readonly id: number;
  readonly prevHash: string;
  readonly rowHash: string;
}

const dirs: string[] = [];

afterEach(() => {
  for (const dir of dirs.splice(0)) {
    // 导出文件被设成只读，Windows 上不先放开写位删不掉。
    for (const name of readdirSync(dir)) {
      const path = join(dir, name);
      if (name.endsWith('.jsonl') || name.endsWith('.jsonl.sha256')) {
        chmodSync(path, 0o666);
      }
    }
    rmSync(dir, { recursive: true, force: true });
  }
});

function harness(storeMigrationsDir = migrationsDir) {
  const dir = mkdtempSync(join(tmpdir(), 'm13-audit-chain-'));
  dirs.push(dir);
  const dbPath = join(dir, 'settings.db');
  const store = openStore(dbPath, storeMigrationsDir);
  return { dir, dbPath, store, writer: createAuditWriter(store) };
}

function entry(kind: AuditKind, note: string): AuditEntryEvent {
  return {
    type: AUDIT_ENTRY_EVENT,
    pluginId: 'approvals',
    taskId: 'task-m13',
    approvalId: 'ap-m13',
    kind,
    actor: 'approvals',
    payload: { note },
    at: Date.now(),
  };
}

function hashes(store: Parameters<typeof createAuditWriter>[0]): Row[] {
  const rows = store.db
    .prepare('SELECT id, prev_hash, row_hash FROM audit ORDER BY id ASC')
    .all() as unknown as { id: number; prev_hash: string; row_hash: string }[];
  return rows.map((row) => ({
    id: Number(row.id),
    prevHash: String(row.prev_hash),
    rowHash: String(row.row_hash),
  }));
}

function runScript(script: string, args: readonly string[]) {
  const result = spawnSync(process.execPath, [script, ...args], { encoding: 'utf8' });
  return { status: result.status, stdout: result.stdout, stderr: result.stderr };
}

function appendFive(writer: ReturnType<typeof createAuditWriter>) {
  const kinds: AuditKind[] = ['dispatch', 'task_card', 'approval', 'command', 'result'];
  for (const [index, kind] of kinds.entries()) {
    writer.append(entry(kind, `第 ${index + 1} 条`));
  }
}

describe('M13 审计哈希链', () => {
  it('连写 5 条后整条链校验通过', () => {
    const { store, dbPath, writer } = harness();
    try {
      appendFive(writer);
      const chain = hashes(store);
      expect(chain).toHaveLength(5);
      expect(chain[0]?.prevHash).toBe('0'.repeat(64));
      expect(chain[1]?.prevHash).toBe(chain[0]?.rowHash);
      expect(chain[4]?.prevHash).toBe(chain[3]?.rowHash);
    } finally {
      store.close();
    }

    const result = runScript(verifyScript, ['--db', dbPath]);
    expect(result.status).toBe(0);
    expect(result.stdout).toContain('核了 5 条');
  });

  it('用 SQL 绕过触发器改掉中间一条，校验指出这一条并以退出码 1 结束', () => {
    const { store, dbPath, writer } = harness();
    try {
      appendFive(writer);
      const target = hashes(store)[2];
      expect(target).toBeDefined();
      store.db.exec('DROP TRIGGER audit_no_update');
      store.db
        .prepare('UPDATE audit SET actor = ?, payload = ? WHERE id = ?')
        .run('attacker', JSON.stringify({ note: '被改过' }), target?.id ?? 0);
      store.db.exec(UPDATE_TRIGGER);
    } finally {
      store.close();
    }

    const result = runScript(verifyScript, ['--db', dbPath]);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('断链：id=3');
    expect(result.stderr).toContain('存的 row_hash：');
    expect(result.stderr).toContain('实算的 row_hash：');
  });

  it('删掉中间一条，校验在接着的那条上报断链', () => {
    const { store, dbPath, writer } = harness();
    try {
      appendFive(writer);
      store.db.exec('DROP TRIGGER audit_no_delete');
      store.db.prepare('DELETE FROM audit WHERE id = ?').run(3);
      store.db.exec(DELETE_TRIGGER);
    } finally {
      store.close();
    }

    const result = runScript(verifyScript, ['--db', dbPath]);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('断链：id=4');
    expect(result.stderr).toContain('应为的 prev_hash：');
  });

  it('导出成只读 JSON Lines，旁边的 .sha256 与文件内容对得上', () => {
    const { dir, dbPath, store, writer } = harness();
    const outPath = join(dir, 'audit-export.jsonl');
    try {
      appendFive(writer);
    } finally {
      store.close();
    }

    const result = runScript(exportScript, ['--db', dbPath, '--out', outPath]);
    expect(result.status).toBe(0);

    const body = readFileSync(outPath, 'utf8');
    const lines = body.trimEnd().split('\n');
    expect(lines).toHaveLength(5);
    const first = JSON.parse(lines[0] ?? '{}') as Record<string, unknown>;
    expect(Object.keys(first)).toContain('prev_hash');
    expect(Object.keys(first)).toContain('row_hash');
    expect(first['prev_hash']).toBe('0'.repeat(64));

    const mode = statSync(outPath).mode;
    expect(mode & 0o222).toBe(0);
    expect(() => {
      writeFileSync(outPath, 'tamper', 'utf8');
    }).toThrow();

    const checksum = readFileSync(`${outPath}.sha256`, 'utf8').trim();
    expect(checksum).toBe(createHash('sha256').update(readFileSync(outPath)).digest('hex'));
    expect(existsSync(`${outPath}.sha256`)).toBe(true);
  });

  it('迁移前已有的旧记录在 007 里补算后能通过校验', () => {
    const dir = mkdtempSync(join(tmpdir(), 'm13-audit-legacy-'));
    dirs.push(dir);
    const oldMigrations = join(dir, 'migrations-before-007');
    copyTree(migrationsDir, oldMigrations);
    // 按迁移文件名定位 007：删掉它及它之后的所有迁移，只留 007 之前的（到 006 为止）。
    // 只删 007 会让 008、009 把 user_version 推到 9，重开时 007 反而被跳过。
    const fromTarget = readdirSync(oldMigrations)
      .filter((name) => /^\d{3}-/.test(name))
      .sort()
      .filter((name) => name >= '007-');
    for (const name of fromTarget) {
      rmSync(join(oldMigrations, name));
    }

    const dbPath = join(dir, 'settings.db');
    const legacyStore = openStore(dbPath, oldMigrations);
    try {
      const insert = legacyStore.db.prepare(
        'INSERT INTO audit (task_id, approval_id, kind, actor, payload, created_at) VALUES (?, ?, ?, ?, ?, ?)',
      );
      for (let index = 0; index < 3; index += 1) {
        insert.run(
          'task-old',
          'ap-old',
          'dispatch',
          'approvals',
          JSON.stringify({ note: `旧记录 ${index}`, quote: '带"引号"与\\反斜杠' }),
          1700000000000 + index,
        );
      }
    } finally {
      legacyStore.close();
    }

    // 用完整迁移目录重开：007 会给这 3 条旧记录按 id 顺序补算哈希。
    const upgraded = openStore(dbPath, migrationsDir);
    let chain: Row[];
    try {
      chain = hashes(upgraded);
    } finally {
      upgraded.close();
    }
    expect(chain).toHaveLength(3);
    expect(chain[0]?.prevHash).toBe('0'.repeat(64));
    expect(chain[1]?.prevHash).toBe(chain[0]?.rowHash);
    expect(chain[2]?.prevHash).toBe(chain[1]?.rowHash);
    expect(chain.every((row) => /^[0-9a-f]{64}$/.test(row.rowHash))).toBe(true);

    const result = runScript(verifyScript, ['--db', dbPath]);
    expect(result.status).toBe(0);
    expect(result.stdout).toContain('核了 3 条');
  });

  it('链断后写重新起头标记，校验把标记报成断点、之后一段照常校验', () => {
    const { store, dbPath, writer } = harness();
    try {
      appendFive(writer);
      store.db.exec('DROP TRIGGER audit_no_update');
      store.db.prepare('UPDATE audit SET row_hash = ? WHERE id = ?').run('f'.repeat(64), 5);
      store.db.exec(UPDATE_TRIGGER);
      expect(writer.append(entry('result', '断后第一条')).ok).toBe(true);
      expect(writer.append(entry('result', '断后第二条')).ok).toBe(true);
    } finally {
      store.close();
    }

    const result = runScript(verifyScript, ['--db', dbPath]);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('断点：id=6');
    expect(result.stderr).toContain('上一断裂记录 id=5');
    expect(result.stdout).toContain('断点之后的记录校验通过：2 条');
    expect(result.stderr).not.toContain('断链：');
  });
});
