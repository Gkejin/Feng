import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { latestMigrationVersion, openStore } from '../../packages/store/src/db';

const scriptPath = fileURLToPath(
  new URL('../../packages/store/scripts/copy-migrations.mjs', import.meta.url),
);
const sourceDir = fileURLToPath(new URL('../../packages/store/migrations', import.meta.url));
const temporaryDirs: string[] = [];

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'store-migrations-'));
  temporaryDirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of temporaryDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

const migrationNames = [
  '001-init.sql',
  '002-approval-hash.sql',
  '003-audit.sql',
  '004-groups.sql',
  '005-worktrees.sql',
  '006-memory.sql',
  '007-audit-chain.sql',
  '008-session-history.sql',
  '009-worktree-note.sql',
  '010-schedules.sql',
  '011-dispatch-rules.sql',
  '012-groups-message-extra.sql',
  '013-task-center.sql',
  '014-worktree-undo.sql',
  '015-groups-extras.sql',
  '016-approval-cards.sql',
  '017-session-trash.sql',
  '018-task-center-applied.sql',
];

describe('迁移脚本复制', () => {
  it('把 .sql 原样复制到目标目录', () => {
    const target = tempDir();
    execFileSync(process.execPath, [scriptPath, sourceDir, target], { encoding: 'utf8' });

    expect(readdirSync(target).sort()).toEqual(migrationNames);
    for (const name of migrationNames) {
      expect(readFileSync(join(target, name), 'utf8')).toBe(
        readFileSync(join(sourceDir, name), 'utf8'),
      );
    }
  });

  it('源目录不存在就报错退出，不留半个目录', () => {
    const target = tempDir();
    expect(() =>
      execFileSync(process.execPath, [scriptPath, join(tempDir(), 'missing'), target], {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
      }),
    ).toThrow();
  });

  it('迁移脚本必须是 STRICT 表', () => {
    const sql = readFileSync(join(sourceDir, '001-init.sql'), 'utf8');
    for (const table of ['settings', 'settings_snapshot', 'store_meta']) {
      expect(sql).toContain(`CREATE TABLE IF NOT EXISTS ${table}`);
    }
    expect(sql.match(/STRICT/g)?.length ?? 0).toBe(3);

    const approvalSql = readFileSync(join(sourceDir, '002-approval-hash.sql'), 'utf8');
    expect(approvalSql).toContain('CREATE TABLE IF NOT EXISTS approvals');
    expect(approvalSql).toContain('command_hash');
    expect(approvalSql).toContain('STRICT');

    const auditSql = readFileSync(join(sourceDir, '003-audit.sql'), 'utf8');
    expect(auditSql).toContain('CREATE TABLE IF NOT EXISTS audit');
    expect(auditSql).toContain('BEFORE UPDATE ON audit');
    expect(auditSql).toContain('BEFORE DELETE ON audit');
    expect(auditSql).toContain('STRICT');

    const groupsSql = readFileSync(join(sourceDir, '004-groups.sql'), 'utf8');
    for (const table of [
      'groups',
      'sessions',
      'messages',
      'activity_inbox',
      'usage_daily',
      'context_compactions',
      'avatar_refs',
    ]) {
      expect(groupsSql).toContain(`CREATE TABLE IF NOT EXISTS ${table}`);
    }
    expect(groupsSql.match(/STRICT/g)?.length ?? 0).toBe(7);

    const historySql = readFileSync(join(sourceDir, '008-session-history.sql'), 'utf8');
    expect(historySql).toContain('ALTER TABLE sessions ADD COLUMN source_session_id TEXT');
    expect(historySql).toContain('ALTER TABLE sessions ADD COLUMN fork_message_id TEXT');
    expect(historySql).toContain('USING fts5(');
    expect(historySql).toContain("content='messages'");
    expect(historySql).toContain('AFTER INSERT ON messages');
    expect(historySql).toContain('AFTER UPDATE ON messages');
    expect(historySql).toContain('AFTER DELETE ON messages');

    const noteSql = readFileSync(join(sourceDir, '009-worktree-note.sql'), 'utf8');
    expect(noteSql).toContain("ALTER TABLE worktrees ADD COLUMN note TEXT NOT NULL DEFAULT ''");

    const schedulesSql = readFileSync(join(sourceDir, '010-schedules.sql'), 'utf8');
    expect(schedulesSql).toContain('CREATE TABLE IF NOT EXISTS schedules');
    expect(schedulesSql).toContain('id TEXT PRIMARY KEY NOT NULL');
    expect(schedulesSql).toContain('created_at TEXT NOT NULL');
    expect(schedulesSql).toContain('STRICT');

    const rulesSql = readFileSync(join(sourceDir, '011-dispatch-rules.sql'), 'utf8');
    expect(rulesSql).toContain('CREATE TABLE IF NOT EXISTS dispatch_rules');
    expect(rulesSql).toContain('data TEXT NOT NULL');
    expect(rulesSql).toContain('version INTEGER NOT NULL');
    expect(rulesSql).toContain('STRICT');
  });

  it('009 迁移给工作副本表加备注列，默认空串', () => {
    const store = openStore(join(tempDir(), 'note.db'), sourceDir);
    try {
      expect(store.db.prepare('PRAGMA user_version').get()).toEqual({
        user_version: latestMigrationVersion(sourceDir),
      });
      const columns = store.db
        .prepare("SELECT name FROM pragma_table_info('worktrees')")
        .all()
        .map((item) => (item as { name: string }).name);
      expect(columns).toContain('note');
      store.db.exec(
        "INSERT INTO worktrees (id, task_id, member_id, repo_path, worktree_path, branch, base_ref, allowed_paths, status, created_at) VALUES ('wt-1', 't', 'm', '/r', '/w', 'pa/t', 'HEAD', '[]', 'active', 1)",
      );
      expect(store.db.prepare('SELECT note FROM worktrees WHERE id = ?').get('wt-1')).toEqual({
        note: '',
      });
    } finally {
      store.close();
    }
  });

  it('010 迁移建调度表，时间列存 ISO 字符串', () => {
    const store = openStore(join(tempDir(), 'schedules.db'), sourceDir);
    try {
      expect(store.db.prepare('PRAGMA user_version').get()).toEqual({
        user_version: latestMigrationVersion(sourceDir),
      });
      const columns = store.db
        .prepare("SELECT name FROM pragma_table_info('schedules')")
        .all()
        .map((item) => (item as { name: string }).name);
      expect(columns).toEqual([
        'id',
        'cron',
        'timezone',
        'text',
        'member_id',
        'session_mode',
        'session_id',
        'worktree',
        'catch_up',
        'paused',
        'created_at',
        'last_run',
        'resumed_at',
        'anchor_at',
      ]);
      store.db.exec(
        `INSERT INTO schedules (id, cron, timezone, "text", member_id, session_mode, session_id, worktree, catch_up, paused, created_at, last_run, resumed_at, anchor_at) VALUES ('sch-1', '*/1 * * * *', 'Asia/Shanghai', '检查', 'member-1', 'new', NULL, NULL, 'latest', 0, '2026-11-19T00:00:00.000Z', NULL, NULL, '2026-11-19T00:08:00.000Z')`,
      );
      expect(
        store.db
          .prepare('SELECT created_at, last_run, anchor_at FROM schedules WHERE id = ?')
          .get('sch-1'),
      ).toEqual({
        created_at: '2026-11-19T00:00:00.000Z',
        last_run: null,
        anchor_at: '2026-11-19T00:08:00.000Z',
      });
    } finally {
      store.close();
    }
  });

  it('脚本不改动源文件内容', () => {
    const before = readFileSync(join(sourceDir, '001-init.sql'), 'utf8');
    const target = tempDir();
    execFileSync(process.execPath, [scriptPath, sourceDir, target], { encoding: 'utf8' });
    expect(readFileSync(join(sourceDir, '001-init.sql'), 'utf8')).toBe(before);
    writeFileSync(join(sourceDir, '001-init.sql'), before, 'utf8');
  });

  it('008 建出的全文索引跟着消息增删改同步', () => {
    const store = openStore(join(tempDir(), 'history.db'), sourceDir);
    try {
      expect(store.db.prepare('PRAGMA user_version').get()).toEqual({
        user_version: latestMigrationVersion(sourceDir),
      });
      store.db.exec(
        "INSERT INTO groups (id, name, roles, members, created_at, updated_at) VALUES ('g1', '群', '[]', '[]', 1, 1)",
      );
      store.db.exec(
        "INSERT INTO sessions (id, group_id, title, title_source, created_at, updated_at) VALUES ('s1', 'g1', '会话', 'app-generated', 1, 1)",
      );
      store.db.exec(
        "INSERT INTO messages (id, session_id, group_id, text, member_id, role, at, seq) VALUES ('m1', 's1', 'g1', 'lastweek-keyword found', 'a', 'member', 1, 1)",
      );
      const hit = store.db
        .prepare("SELECT rowid FROM messages_fts WHERE messages_fts MATCH 'keyword'")
        .get();
      expect(hit).toBeDefined();
      store.db.exec("UPDATE messages SET text = 'changed-content' WHERE id = 'm1'");
      expect(
        store.db.prepare("SELECT rowid FROM messages_fts WHERE messages_fts MATCH 'keyword'").get(),
      ).toBeUndefined();
      store.db.exec("DELETE FROM messages WHERE id = 'm1'");
      expect(store.db.prepare('SELECT count(*) AS n FROM messages_fts').get()).toEqual({ n: 0 });
    } finally {
      store.close();
    }
  });
});
