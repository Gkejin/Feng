import { describe, expect, it } from 'vitest';

const { createGroup, createGroupState, createSession, appendMessage } =
  await import('../../plugins/groups/state.mjs');
const persistUrl = new URL('../../plugins/groups/persist.mjs', import.meta.url).href;
const { createGroupsPersistence } = (await import(persistUrl)) as unknown as {
  createGroupsPersistence: (store: unknown) => {
    restore: (state: unknown) => void;
    sync: (state: unknown) => void;
    saveItems: (state: unknown, items: unknown[]) => void;
    deleteSession: (sessionId: string, messageIds: string[]) => void;
  };
};

/** 假 store：带真实外键约束——群不在库里 putSession 返回 false，会话不在库里 putMessage 返回 false。 */
function fakeStore() {
  const groups = new Map<string, unknown>();
  const sessions = new Map<string, unknown>();
  const messages = new Map<string, unknown>();
  return {
    groups,
    sessions,
    messages,
    load() {
      return { groups: [], sessions: [], messages: [], extras: [] };
    },
    putGroup(record: { id: string }) {
      groups.set(record.id, record);
      return true;
    },
    putSession(record: { id: string; groupId: string }) {
      if (!groups.has(record.groupId)) return false;
      sessions.set(record.id, record);
      return true;
    },
    putMessage(record: { id: string; sessionId: string }) {
      if (!sessions.has(record.sessionId)) return false;
      messages.set(record.id, record);
      return true;
    },
    putExtra() {
      // 假 store 不存别的状态，空实现即可。
      return undefined;
    },
    deleteSession(sessionId: string) {
      sessions.delete(sessionId);
    },
  };
}

describe('会话落库重试', () => {
  it('群还没写进库时建的会话和消息，群写进去后补写，不再永远丢', () => {
    const store = fakeStore();
    const persistence = createGroupsPersistence(store);
    const state = createGroupState();

    // 群还没写进库：先建会话、再写一条消息。
    createSession(state, { id: 's-1', groupId: 'g-1', appTitle: '清掉旧的构建目录' });
    appendMessage(state, {
      id: 'm-1',
      sessionId: 's-1',
      groupId: 'g-1',
      text: '清掉旧的构建目录',
      role: 'user',
    });

    // 第一次同步：群不在库里，putSession / putMessage 都返回 false，写不进去。
    persistence.sync(state);
    expect(store.sessions.size).toBe(0);
    expect(store.messages.size).toBe(0);

    // 群这时才写进库。
    createGroup(state, { id: 'g-1', name: '文档站重构' });

    // 第二次同步：群、会话、消息都补写进去。
    persistence.sync(state);
    expect(store.groups.has('g-1')).toBe(true);
    expect(store.sessions.has('s-1')).toBe(true);
    expect(store.messages.has('m-1')).toBe(true);
  });
});
