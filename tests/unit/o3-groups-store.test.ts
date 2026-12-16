import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { createGroupsStore, openStore } from '../../packages/store/src/index';

const { createGroup, createGroupState, setGroupRoles } =
  await import('../../plugins/groups/state.mjs');
const persistUrl = new URL('../../plugins/groups/persist.mjs', import.meta.url).href;
const { createGroupsPersistence } = (await import(persistUrl)) as unknown as {
  createGroupsPersistence: (store: unknown) => {
    restore: (state: unknown) => void;
    sync: (state: unknown) => void;
    saveItems: (state: unknown, items: unknown[]) => void;
  };
};

const migrationsDir = fileURLToPath(new URL('../../packages/store/migrations', import.meta.url));
const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

function tempDb(): string {
  const dir = mkdtempSync(join(tmpdir(), 'o3-groups-store-'));
  dirs.push(dir);
  return join(dir, 'settings.db');
}

const GROUP = {
  id: 'g-1',
  name: '文档站重构',
  roles: ['主助手', '执行成员'],
  roster: [{ id: 'fake-member', name: '假成员（M5）', status: 'idle', worktreeId: '' }],
  createdAt: 1000,
  updatedAt: 1000,
};
const SESSION = {
  id: 's-1',
  groupId: 'g-1',
  title: '清掉旧的构建目录',
  titleSource: 'first-message',
  archived: false,
  createdAt: 1100,
  updatedAt: 1200,
};
const TOOL_CALL = {
  id: 'm-2',
  sessionId: 's-1',
  groupId: 'g-1',
  text: '删除旧的构建目录 build',
  memberId: 'fake-member',
  role: 'tool_call',
  at: 1300,
  seq: 2,
  extra: {
    round: 1,
    updatedAt: 1350,
    detail: { toolCallId: 'call-1', kind: 'delete', status: 'completed', approval: 'approved' },
  },
};

describe('群与消息落盘', () => {
  it('群、会话、带细节的时间线条目写进去，关库再开原样读回来', () => {
    const path = tempDb();
    const first = openStore(path, migrationsDir);
    const store = createGroupsStore(first);
    expect(store.putGroup(GROUP)).toBe(true);
    expect(store.putSession(SESSION)).toBe(true);
    expect(
      store.putMessage({
        id: 'm-1',
        sessionId: 's-1',
        groupId: 'g-1',
        text: 'o2-danger 把旧的构建目录清掉',
        memberId: 'user',
        role: 'user',
        at: 1200,
        seq: 1,
        extra: { recipients: ['fake-member'] },
      }),
    ).toBe(true);
    expect(store.putMessage(TOOL_CALL)).toBe(true);
    first.close();

    const second = openStore(path, migrationsDir);
    try {
      const loaded = createGroupsStore(second).load();
      expect(loaded.groups).toEqual([GROUP]);
      // 不是分叉、没归档过的会话：来源和归档时刻读回来是空的。
      expect(loaded.sessions).toEqual([
        {
          ...SESSION,
          sourceSessionId: null,
          forkMessageId: null,
          archivedAt: null,
          deletedAt: null,
        },
      ]);
      expect(loaded.messages.map((message) => message.id)).toEqual(['m-1', 'm-2']);
      expect(loaded.messages[1]).toEqual(TOOL_CALL);
      expect(loaded.messages[0]?.extra).toEqual({ recipients: ['fake-member'] });
    } finally {
      second.close();
    }
  });

  it('同一编号再写就是覆盖：回复长了、群改了角色都只留最新一份', () => {
    const opened = openStore(tempDb(), migrationsDir);
    try {
      const store = createGroupsStore(opened);
      store.putGroup(GROUP);
      store.putSession(SESSION);
      store.putMessage(TOOL_CALL);
      store.putGroup({ ...GROUP, roles: ['主脑'], updatedAt: 2000 });
      store.putMessage({
        ...TOOL_CALL,
        text: '删除旧的构建目录 build（第二次）',
        extra: { ...TOOL_CALL.extra, updatedAt: 2100 },
      });
      const loaded = store.load();
      expect(loaded.groups).toHaveLength(1);
      expect(loaded.groups[0]?.roles).toEqual(['主脑']);
      // 库里照旧存着旧叫法：过一遍载入（createGroup）就换成「主助手」，不会被角色表过滤掉。
      const stored = loaded.groups[0];
      if (stored === undefined) throw new Error('群没载回来');
      const state = createGroupState();
      createGroup(state, stored);
      expect(state.groups[0]?.roles).toEqual(['主助手']);
      expect(loaded.groups[0]?.updatedAt).toBe(2000);
      expect(loaded.messages).toHaveLength(1);
      expect(loaded.messages[0]?.text).toBe('删除旧的构建目录 build（第二次）');
      expect(loaded.messages[0]?.extra['updatedAt']).toBe(2100);
    } finally {
      opened.close();
    }
  });

  it('设角色传旧叫法「主脑」「管家」：都换成「主助手」存进群，不重复', () => {
    const state = createGroupState();
    createGroup(state, { id: 'g-1', name: '文档站重构' });
    const group = setGroupRoles(state, 'g-1', ['管家', '主脑', '审阅成员']);
    expect(group?.roles).toEqual(['主助手', '审阅成员']);
  });

  it('库里存着旧叫法「主脑」「管家」的群：走 restore() 载入内存换成「主助手」，库里也改写', () => {
    const path = tempDb();
    const first = openStore(path, migrationsDir);
    const store = createGroupsStore(first);
    expect(store.putGroup({ ...GROUP, roles: ['管家', '主脑'] })).toBe(true);
    first.close();

    const second = openStore(path, migrationsDir);
    try {
      const persistence = createGroupsPersistence(createGroupsStore(second));
      const state = createGroupState();
      persistence.restore(state);
      expect(state.groups[0]?.roles).toEqual(['主助手']);
      // 读回时换了名就当场写回库里：库里不再留旧叫法。
      expect(createGroupsStore(second).load().groups[0]?.roles).toEqual(['主助手']);
    } finally {
      second.close();
    }
  });

  it('分叉来源和归档时刻跟着会话存；别的状态按类别和编号存，给 null 就删', () => {
    const opened = openStore(tempDb(), migrationsDir);
    try {
      const store = createGroupsStore(opened);
      store.putGroup(GROUP);
      store.putSession({
        ...SESSION,
        id: 's-fork',
        sourceSessionId: 's-1',
        forkMessageId: 'm-2',
        archived: true,
        archivedAt: 1500,
      });
      store.putExtra('queue', 's-fork', [{ id: 'q-1', record: { text: '排着的' } }]);
      store.putExtra('draft', 'new:g-1', { text: '没发的', attachments: [] });
      const loaded = store.load();
      expect(loaded.sessions[0]).toMatchObject({
        sourceSessionId: 's-1',
        forkMessageId: 'm-2',
        archivedAt: 1500,
      });
      expect(loaded.extras).toEqual([
        { kind: 'draft', id: 'new:g-1', payload: { text: '没发的', attachments: [] } },
        { kind: 'queue', id: 's-fork', payload: [{ id: 'q-1', record: { text: '排着的' } }] },
      ]);
      store.putExtra('queue', 's-fork', null);
      expect(store.load().extras.map((extra) => extra.kind)).toEqual(['draft']);
    } finally {
      opened.close();
    }
  });

  it('没进群的临时会话和它的消息不落盘，也不报错', () => {
    const opened = openStore(tempDb(), migrationsDir);
    try {
      const store = createGroupsStore(opened);
      expect(store.putSession({ ...SESSION, id: 'idle', groupId: '' })).toBe(false);
      expect(store.putMessage({ ...TOOL_CALL, sessionId: 'idle', groupId: '' })).toBe(false);
      store.putGroup(GROUP);
      store.putSession(SESSION);
      // 会话在、但群号对不上：也不写，免得消息挂到别的群下面。
      expect(store.putMessage({ ...TOOL_CALL, groupId: 'g-other' })).toBe(false);
      expect(store.load().messages).toEqual([]);
    } finally {
      opened.close();
    }
  });

  it('删会话连消息一起删，别的会话不受影响，删完关库再开也没有', () => {
    const path = tempDb();
    const first = openStore(path, migrationsDir);
    const store = createGroupsStore(first);
    store.putGroup(GROUP);
    store.putSession(SESSION);
    store.putSession({ ...SESSION, id: 's-2', title: '留着的会话' });
    store.putMessage(TOOL_CALL);
    store.putMessage({ ...TOOL_CALL, id: 'm-keep', sessionId: 's-2' });
    store.deleteSession('s-1');
    first.close();
    const second = openStore(path, migrationsDir);
    try {
      const loaded = createGroupsStore(second).load();
      expect(loaded.sessions.map((item) => item.id)).toEqual(['s-2']);
      expect(loaded.messages.map((item) => item.id)).toEqual(['m-keep']);
    } finally {
      second.close();
    }
  });
});
