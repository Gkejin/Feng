import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { openStore } from './db';
import { createGroupsStore } from './groups';

const migrationsDir = fileURLToPath(new URL('../migrations', import.meta.url));
const temporaryDirs: string[] = [];

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'store-groups-test-'));
  temporaryDirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of temporaryDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe('createGroupsStore', () => {
  it('彻底删会话时，审批卡、计划、定时调度跟着一起删，别的会话一行不动', () => {
    const store = openStore(join(tempDir(), 'settings.db'), migrationsDir);
    try {
      const groups = createGroupsStore(store);
      expect(
        groups.putGroup({
          id: 'g1',
          name: '群一',
          roles: [],
          roster: [],
          createdAt: 1,
          updatedAt: 1,
        }),
      ).toBe(true);
      for (const id of ['s1', 's2']) {
        expect(
          groups.putSession({
            id,
            groupId: 'g1',
            title: id,
            titleSource: 'user',
            archived: false,
            createdAt: 1,
            updatedAt: 1,
          }),
        ).toBe(true);
        expect(
          groups.putMessage({
            id: `${id}-m1`,
            sessionId: id,
            groupId: 'g1',
            text: 'hi',
            memberId: 'feng',
            role: 'assistant',
            at: 1,
            seq: 1,
            extra: {},
          }),
        ).toBe(true);
      }

      const insertApproval = store.db.prepare(
        "INSERT INTO approvals (id, task_id, command, paths, work_copy, command_hash, status, created_at, updated_at, session_id) VALUES (?, '', '', '[]', '', '', 'pending', 1, 1, ?)",
      );
      const insertPlan = store.db.prepare(
        'INSERT INTO approval_plans (id, session_id, task_id, plan, updated_at) VALUES (?, ?, ?, ?, 1)',
      );
      const insertSchedule = store.db.prepare(
        "INSERT INTO schedules (id, cron, timezone, \"text\", member_id, session_mode, session_id, catch_up, paused, created_at) VALUES (?, '0 * * * *', 'Asia/Shanghai', 't', 'feng', 'new', ?, 'skip', 0, '2025-01-01T00:00:00.000Z')",
      );
      for (const id of ['s1', 's2']) {
        insertApproval.run(`${id}-a1`, id);
        insertPlan.run(`${id}-p1`, id, `${id}-t1`, '{}');
        insertSchedule.run(`${id}-c1`, id);
      }

      groups.deleteSession('s1');

      const ids = (table: string) =>
        (
          store.db.prepare(`SELECT id FROM ${table} ORDER BY id`).all() as unknown as {
            id: string;
          }[]
        ).map((row) => row.id);
      expect(ids('approvals')).toEqual(['s2-a1']);
      expect(ids('approval_plans')).toEqual(['s2-p1']);
      expect(ids('schedules')).toEqual(['s2-c1']);
      expect(ids('sessions')).toEqual(['s2']);
      expect(ids('messages')).toEqual(['s2-m1']);
      expect(groups.load().sessions.map((item) => item.id)).toEqual(['s2']);
    } finally {
      store.close();
    }
  });

  it('删群：群里还有会话时不删、回 false；会话删光后删掉群，库里不再有它', () => {
    const store = openStore(join(tempDir(), 'settings.db'), migrationsDir);
    try {
      const groups = createGroupsStore(store);
      const makeGroup = (id: string) => ({
        id,
        name: id,
        roles: [],
        roster: [],
        createdAt: 1,
        updatedAt: 1,
      });
      expect(groups.putGroup(makeGroup('g1'))).toBe(true);
      expect(groups.putGroup(makeGroup('g2'))).toBe(true);
      expect(
        groups.putSession({
          id: 's1',
          groupId: 'g1',
          title: '会话一',
          titleSource: 'user',
          archived: false,
          createdAt: 1,
          updatedAt: 1,
        }),
      ).toBe(true);

      // 群里还有会话：不删，回 false，两个群都还在。
      expect(groups.deleteGroup('g1')).toBe(false);
      expect(groups.load().groups.map((item) => item.id)).toEqual(['g1', 'g2']);

      // 会话删光后再删群：删掉了，库里只剩 g2，再删一次回 false。
      groups.deleteSession('s1');
      expect(groups.deleteGroup('g1')).toBe(true);
      expect(groups.deleteGroup('g1')).toBe(false);
      expect(groups.load().groups.map((item) => item.id)).toEqual(['g2']);
      expect(groups.load().sessions.map((item) => item.id)).toEqual([]);
    } finally {
      store.close();
    }
  });
});

describe('createGroupsStore 整批写', () => {
  function seeded() {
    const store = openStore(join(tempDir(), 'settings.db'), migrationsDir);
    const groups = createGroupsStore(store);
    groups.putGroup({ id: 'g1', name: '群一', roles: [], roster: [], createdAt: 1, updatedAt: 1 });
    const session = (id: string, deletedAt?: number) => ({
      id,
      groupId: 'g1',
      title: id,
      titleSource: 'user',
      archived: false,
      createdAt: 1,
      updatedAt: 2,
      ...(deletedAt === undefined ? {} : { deletedAt }),
    });
    return { store, groups, session };
  }

  it('batch 里几百条一起提交，里面套着删会话也行；出错整批退回', () => {
    const { store, groups, session } = seeded();
    try {
      groups.batch(() => {
        for (let index = 0; index < 400; index += 1) groups.putSession(session(`s${index}`));
      });
      groups.batch(() => {
        for (let index = 0; index < 200; index += 1) groups.deleteSession(`s${index}`);
      });
      expect(groups.load().sessions).toHaveLength(200);
      expect(() =>
        groups.batch(() => {
          groups.deleteSession('s300');
          throw new Error('中途坏了');
        }),
      ).toThrow('中途坏了');
      // 退回了：s300 还在，库也没留在事务里（下一次写照常成）。
      expect(groups.load().sessions.some((item) => item.id === 's300')).toBe(true);
      expect(groups.putSession(session('after'))).toBe(true);
      // 群里还有会话时删群照旧拒绝，套在 batch 里也一样。
      expect(groups.batch(() => groups.deleteGroup('g1'))).toBe(false);
    } finally {
      store.close();
    }
  });
});
