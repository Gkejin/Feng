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
const groupsServer = (await import('../../plugins/groups/server/index.mjs')) as unknown as {
  default: (ctx: Record<string, unknown>, resources: Record<string, unknown>) => Promise<void>;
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

/** 库里预置：一个群、一个会话、一条排队消息；restore 不恢复「在回话」，起来后没人在回话。 */
function preloadedStore() {
  return {
    load() {
      return {
        groups: [
          {
            id: 'g-r',
            name: '重启恢复群',
            roster: [{ id: 'claude', label: '克劳德' }],
            roles: [],
            createdAt: 1,
            updatedAt: 1,
          },
        ],
        sessions: [
          {
            id: 'c-r',
            groupId: 'g-r',
            title: '重启前的会话',
            titleSource: 'app-generated',
            archived: false,
            createdAt: 1,
            updatedAt: 1,
          },
        ],
        messages: [],
        extras: [
          {
            kind: 'queue',
            id: 'c-r',
            payload: [
              {
                id: 'q-9',
                record: {
                  sessionId: 'c-r',
                  groupId: 'g-r',
                  text: '重启前排的这句',
                  memberIds: ['claude'],
                  role: 'user',
                },
              },
            ],
          },
        ],
      };
    },
    putGroup() {
      return true;
    },
    putSession() {
      return true;
    },
    putMessage() {
      return true;
    },
    putExtra() {
      return undefined;
    },
    deleteSession() {
      return undefined;
    },
  };
}

/** 假上下文：把 store 挂成 groups:store，事件同步分发并收集，用来断言发出的 prompt。 */
function harnessWithStore(store: unknown) {
  const listeners = new Map<string, Set<(payload: Record<string, unknown>) => void>>();
  const emitted: { type: string; payload: Record<string, unknown> }[] = [];
  const ctx = {
    ['groups:store']: store,
    on(event: string, listener: (payload: Record<string, unknown>) => void) {
      const set = listeners.get(event) ?? new Set();
      set.add(listener);
      listeners.set(event, set);
      return () => set.delete(listener);
    },
    emit(event: string, payload: Record<string, unknown>) {
      emitted.push({ type: event, payload });
      for (const listener of [...(listeners.get(event) ?? [])]) {
        listener(payload);
      }
    },
    effect(callback: () => (() => void) | void) {
      const dispose = callback();
      return typeof dispose === 'function' ? dispose : () => undefined;
    },
  };
  return { ctx, emitted };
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

  it('重启恢复：库里有排队、没人在回话的会话，起群服务后把排队的发出去、队列清空', async () => {
    const { ctx, emitted } = harnessWithStore(preloadedStore());
    await groupsServer.default(ctx, {});

    const prompts = emitted.filter((e) => e.type === 'acp/command' && e.payload['op'] === 'prompt');
    expect(prompts.map((e) => e.payload['text'])).toEqual(['重启前排的这句']);

    const lastState = emitted.filter((e) => e.type === 'groups/state').at(-1)?.payload['state'] as
      Record<string, unknown> | undefined;
    expect(lastState?.['queue']).toEqual([]);
  });
});
