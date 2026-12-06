/**
 * 收起状态（收起时刻、这次收起几条、要补上下文的成员）跟着会话落进基座的真库：
 * rewindSession 之后同步，重开库再 restore，会话上这三项和内存里一样。
 * 会话表没有这三列，落盘按会话编号存进 group_extras（和会话种类一个存法）。
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { createGroupsStore, openStore, type Store } from '../../packages/store/src/index';
import {
  appendMessage,
  createGroup,
  createGroupState,
  createSession,
  rewindSession,
} from '../../plugins/groups/state.mjs';

// persist.mjs 没有配套声明，照 groups-rewind.test.ts 的惯例用 URL 动态导入。
const persistUrl = new URL('../../plugins/groups/persist.mjs', import.meta.url).href;
const { createGroupsPersistence } = (await import(persistUrl)) as unknown as {
  createGroupsPersistence: (store: unknown) => {
    restore: (state: unknown) => void;
    sync: (state: unknown) => void;
    saveItems: (state: unknown, items: unknown[]) => void;
  };
};

const migrationsDir = fileURLToPath(new URL('../../packages/store/migrations', import.meta.url));
const tempDirs: string[] = [];

afterEach(() => {
  // Windows 下 DatabaseSync 的句柄释放是异步的：删不掉就留给系统临时目录，不让用例因此失败。
  for (const dir of tempDirs.splice(0)) {
    try {
      rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
    } catch {
      // 句柄还没放开，系统临时目录自己会清。
    }
  }
});

/** 一个临时库的路径：不建库，等真打开时按迁移建表。 */
function tempDbPath(): string {
  const dir = mkdtempSync(join(tmpdir(), 'groups-rewind-persist-'));
  tempDirs.push(dir);
  return join(dir, 'groups.db');
}

/** 照群服务启动时那样打开真库，再包一层 groups:store。 */
function openGroups(path: string): { store: Store; groups: ReturnType<typeof createGroupsStore> } {
  const store = openStore(path, migrationsDir);
  return { store, groups: createGroupsStore(store) };
}

interface RewindOk {
  ok: true;
  rewoundCount: number;
  rewindPending: string[];
  items: unknown[];
}

/** 甲群、主会话、三句话：用户一句，claude、codex 各回一句。 */
function seeded() {
  const state = createGroupState();
  createGroup(state, { id: 'g-1', name: '甲群', members: ['claude', 'codex'] });
  const session = createSession(state, { id: 's-main', appTitle: '帮手小组', groupId: 'g-1' });
  appendMessage(state, {
    id: 'm-1',
    sessionId: session.id,
    text: '第一句',
    memberId: 'user',
    role: 'user',
    at: 1,
  });
  appendMessage(state, {
    id: 'm-2',
    sessionId: session.id,
    text: '第二句',
    memberId: 'claude',
    role: 'message',
    at: 2,
  });
  appendMessage(state, {
    id: 'm-3',
    sessionId: session.id,
    text: '第三句',
    memberId: 'codex',
    role: 'message',
    at: 3,
  });
  return { state, session };
}

describe('收起状态落进真库', () => {
  it('回退后同步，重开库 restore，三项和内存里一样', () => {
    const path = tempDbPath();
    const first = openGroups(path);
    const { state, session } = seeded();
    const persistence = createGroupsPersistence(first.groups);
    persistence.sync(state);
    const result = rewindSession(state, {
      sessionId: session.id,
      messageId: 'm-2',
    }) as unknown as RewindOk;
    expect(result.ok).toBe(true);
    persistence.sync(state);
    first.store.close();

    const second = openGroups(path);
    try {
      const reloaded = createGroupState();
      createGroupsPersistence(second.groups).restore(reloaded);
      const restored = reloaded.sessions.find((item) => item.id === session.id);
      expect(restored).toBeDefined();
      // 内存里收了 m-2、m-3，要补上下文的是 claude、codex
      expect(typeof session.rewoundAt).toBe('number');
      expect(session.rewoundCount).toBe(2);
      expect(session.rewindPending).toEqual(['claude', 'codex']);
      expect(restored?.rewoundAt).toBe(session.rewoundAt);
      expect(restored?.rewoundCount).toBe(2);
      expect(restored?.rewindPending).toEqual(['claude', 'codex']);
    } finally {
      second.store.close();
    }
  });

  it('成员补过上下文、名单清空后同步，重开库读回空数组', () => {
    const path = tempDbPath();
    const first = openGroups(path);
    const { state, session } = seeded();
    const persistence = createGroupsPersistence(first.groups);
    persistence.sync(state);
    rewindSession(state, { sessionId: session.id, messageId: 'm-2' });
    // 成员都补过上下文了，名单清空
    session.rewindPending = [];
    persistence.sync(state);
    first.store.close();

    const second = openGroups(path);
    try {
      const reloaded = createGroupState();
      createGroupsPersistence(second.groups).restore(reloaded);
      const restored = reloaded.sessions.find((item) => item.id === session.id);
      expect(restored?.rewoundAt).toBe(session.rewoundAt);
      expect(restored?.rewoundCount).toBe(2);
      // 空名单也是「补过了」，读回来不能当成没收起过
      expect(restored?.rewindPending).toEqual([]);
    } finally {
      second.store.close();
    }
  });

  it('没收起过的会话重启后不带这三项', () => {
    const path = tempDbPath();
    const first = openGroups(path);
    const { state, session } = seeded();
    createGroupsPersistence(first.groups).sync(state);
    first.store.close();

    const second = openGroups(path);
    try {
      const reloaded = createGroupState();
      createGroupsPersistence(second.groups).restore(reloaded);
      const restored = reloaded.sessions.find((item) => item.id === session.id);
      expect(restored).toBeDefined();
      expect(restored?.rewoundAt).toBeUndefined();
      expect(restored?.rewoundCount).toBeUndefined();
      expect(restored?.rewindPending).toBeUndefined();
    } finally {
      second.store.close();
    }
  });
});
