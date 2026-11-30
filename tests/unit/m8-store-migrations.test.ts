import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { latestMigrationVersion } from '../../packages/store/src/db';
import { openStore } from '../../packages/store/src/index';

const migrationsDir = fileURLToPath(new URL('../../packages/store/migrations', import.meta.url));
const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe('M8 存储层迁移', () => {
  it('建群、消息、会话元数据与头像引用表；收件箱、用量、压缩记录存进 group_extras', () => {
    const dir = mkdtempSync(join(tmpdir(), 'm8-store-'));
    dirs.push(dir);
    const store = openStore(join(dir, 'settings.db'), migrationsDir);
    try {
      expect(store.db.prepare('PRAGMA user_version').get()).toEqual({
        user_version: latestMigrationVersion(migrationsDir),
      });
      const tables = store.db
        .prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name")
        .all()
        .map((row) => (row as { name: string }).name);
      for (const table of ['groups', 'sessions', 'messages', 'avatar_refs', 'group_extras']) {
        expect(tables).toContain(table);
      }
      // 004 建的三张空表从来没人写过，015 删掉了。
      for (const table of ['activity_inbox', 'usage_daily', 'context_compactions']) {
        expect(tables).not.toContain(table);
      }
      store.db.exec(
        "INSERT INTO groups(id,name,roles,members,created_at,updated_at) VALUES('g-1','甲群','[]','[]',1,1);" +
          "INSERT INTO sessions(id,group_id,title,title_source,archived,created_at,updated_at) VALUES('s-1','g-1','自动标题','app-generated',0,1,1);" +
          "INSERT INTO messages(id,session_id,group_id,text,member_id,role,at,seq) VALUES('m-1','s-1','g-1','你好','fake','message',1,1);" +
          "INSERT INTO avatar_refs(kind,owner_id,name,reference,mime_type,bytes,updated_at) VALUES('group','g-1','头像','g.png','image/png',4,1);",
      );
      expect(store.db.prepare('SELECT title FROM sessions WHERE id = ?').get('s-1')).toEqual({
        title: '自动标题',
      });
      expect(
        store.db.prepare('SELECT reference FROM avatar_refs WHERE owner_id = ?').get('g-1'),
      ).toEqual({
        reference: 'g.png',
      });
    } finally {
      store.close();
    }
  });
});
