/**
 * 侧边会话（kind: 'side'）落盘：存盘再读回，kind 和 sourceSessionId 都还在，重启后仍是侧边会话。
 * 会话表没有「种类」这一列，kind 经 group_extras 的 sessionKind 按会话编号各存一份。
 * 老记录（加 kind 之前存的）没有 kind、sourceSessionId，照常读回，不崩。
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { createGroupsStore, openStore, type Store } from '../../packages/store/src/index';

const migrationsDir = fileURLToPath(new URL('../../packages/store/migrations', import.meta.url));
const dirs: string[] = [];
const opened: Store[] = [];
afterEach(() => {
  for (const store of opened.splice(0)) {
    store.close();
  }
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

function tempDb(): string {
  const dir = mkdtempSync(join(tmpdir(), 'groups-side-persist-'));
  dirs.push(dir);
  return join(dir, 'settings.db');
}

type State = Record<string, unknown>;

interface SessionView extends Record<string, unknown> {
  id: string;
  title?: string;
  kind?: string;
  sourceSessionId?: string | null;
  forkMessageId?: string | null;
}

const groups = (await import('../../plugins/groups/state.mjs')) as unknown as {
  appendMessage: (state: State, input: Record<string, unknown>) => unknown;
  createGroup: (state: State, input: Record<string, unknown>) => unknown;
  createGroupState: () => State;
  createSession: (state: State, input: Record<string, unknown>) => unknown;
  forkSession: (state: State, input: Record<string, unknown>) => unknown;
};

// persist.mjs 没有配套声明，照 groups-rewind.test.ts 的惯例用 URL 动态导入。
const persistUrl = new URL('../../plugins/groups/persist.mjs', import.meta.url).href;
const { createGroupsPersistence } = (await import(persistUrl)) as unknown as {
  createGroupsPersistence: (store: unknown) => {
    restore: (state: State) => void;
    sync: (state: State) => void;
  };
};

type GroupsStore = ReturnType<typeof createGroupsStore>;

interface Handle {
  store: Store;
  groupsStore: GroupsStore;
  persistence: {
    restore: (state: State) => void;
    sync: (state: State) => void;
  };
}

/** 开库、接上落盘：同一个库先关再开一次，就是重启应用。 */
function openDb(path: string): Handle {
  const store = openStore(path, migrationsDir);
  opened.push(store);
  const groupsStore = createGroupsStore(store);
  return { store, groupsStore, persistence: createGroupsPersistence(groupsStore) };
}

function close(handle: Handle): void {
  const index = opened.indexOf(handle.store);
  if (index >= 0) {
    opened.splice(index, 1);
  }
  handle.store.close();
}

function sessionsOf(state: State): SessionView[] {
  return (state['sessions'] ?? []) as SessionView[];
}

function sessionOf(state: State, id: string): SessionView | undefined {
  return sessionsOf(state).find((session) => session.id === id);
}

function extrasOfKind(handle: Handle, kind: string): Record<string, unknown>[] {
  return handle.groupsStore
    .load()
    .extras.filter((extra) => extra.kind === kind)
    .map((extra) => extra.payload as Record<string, unknown>);
}

/** 一个群、一个主会话、两句对话；侧边分叉从第二句分出去。 */
function seeded(): State {
  const state = groups.createGroupState();
  groups.createGroup(state, { id: 'g-1', name: '甲群', members: ['claude', 'codex'] });
  groups.createSession(state, { id: 's-main', appTitle: '主会话', groupId: 'g-1' });
  groups.appendMessage(state, {
    id: 'm-1',
    sessionId: 's-main',
    text: '先看看构建目录',
    memberId: 'user',
    role: 'user',
    at: 1,
  });
  groups.appendMessage(state, {
    id: 'm-2',
    sessionId: 's-main',
    text: '看过了，构建目录是旧的',
    memberId: 'claude',
    role: 'message',
    at: 2,
  });
  return state;
}

describe('侧边会话落盘', () => {
  it('kind 和 sourceSessionId 存盘再读回都还在，重启一次还是侧边会话', () => {
    const path = tempDb();
    const first = openDb(path);
    const state = seeded();
    expect(
      groups.forkSession(state, {
        id: 's-side',
        sessionId: 's-main',
        fromMessageId: 'm-2',
        mode: 'side',
      }),
    ).not.toBeNull();
    expect(sessionOf(state, 's-side')?.kind).toBe('side');
    // 普通分叉不记 kind：读回也不该凭空多出一个。
    expect(
      groups.forkSession(state, { id: 's-fork', sessionId: 's-main', fromMessageId: 'm-1' }),
    ).not.toBeNull();
    first.persistence.sync(state);
    expect(extrasOfKind(first, 'sessionKind')).toEqual([{ kind: 'side' }]);
    close(first);

    const second = openDb(path);
    const restored = groups.createGroupState();
    second.persistence.restore(restored);
    const side = sessionOf(restored, 's-side');
    expect(side?.kind).toBe('side');
    expect(side?.sourceSessionId).toBe('s-main');
    expect(side?.forkMessageId).toBe('m-2');
    expect(side?.title).toBe('主会话（侧边）');
    const plain = sessionOf(restored, 's-fork');
    expect(plain?.sourceSessionId).toBe('s-main');
    expect(plain?.kind).toBeUndefined();

    // 读回后再同步：sessionKind 只留一份，不会越存越多。
    second.persistence.sync(restored);
    expect(extrasOfKind(second, 'sessionKind')).toEqual([{ kind: 'side' }]);
    close(second);

    const third = openDb(path);
    const again = groups.createGroupState();
    third.persistence.restore(again);
    expect(sessionOf(again, 's-side')?.kind).toBe('side');
  });

  it('老记录没有 kind 和 sourceSessionId，照常读回不崩', () => {
    const path = tempDb();
    const first = openDb(path);
    first.groupsStore.putGroup({
      id: 'g-old',
      name: '老群',
      roles: [],
      roster: [],
      createdAt: 1,
      updatedAt: 1,
    });
    first.groupsStore.putSession({
      id: 's-old',
      groupId: 'g-old',
      title: '老会话',
      titleSource: 'default',
      archived: false,
      createdAt: 2,
      updatedAt: 2,
    });
    // 有分叉来源、但加 kind 之前存的会话：来源照旧留着，kind 没有。
    first.groupsStore.putSession({
      id: 's-old-fork',
      groupId: 'g-old',
      title: '老分叉',
      titleSource: 'default',
      archived: false,
      createdAt: 3,
      updatedAt: 3,
      sourceSessionId: 's-old',
    });
    close(first);

    const second = openDb(path);
    const restored = groups.createGroupState();
    expect(() => second.persistence.restore(restored)).not.toThrow();
    const old = sessionOf(restored, 's-old');
    expect(old?.title).toBe('老会话');
    expect(old?.kind).toBeUndefined();
    expect(old?.sourceSessionId).toBeUndefined();
    const oldFork = sessionOf(restored, 's-old-fork');
    expect(oldFork?.sourceSessionId).toBe('s-old');
    expect(oldFork?.kind).toBeUndefined();
    expect(extrasOfKind(second, 'sessionKind')).toEqual([]);
  });
});
