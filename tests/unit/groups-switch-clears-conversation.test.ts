/**
 * 后台换群当前对话跟着换：后台 groupsCommand 先 createGroup 再 switchGroup 切到新建的空群，
 * 当前对话清空；切到有对话的群，当前对话取那个群最近的一条。
 */
import { describe, expect, it } from 'vitest';
import {
  createGroup,
  createGroupState,
  createSession,
  switchGroup,
} from '../../plugins/groups/state.mjs';

const groupsServer = (await import('../../plugins/groups/server/index.mjs')) as unknown as {
  default: (ctx: unknown, resources: Record<string, unknown>) => Promise<void>;
};

type Payload = Record<string, unknown>;

interface StateView {
  sessionId?: string;
  activeGroupId?: string;
  page?: { messages?: { id: string; text: string }[] };
}

describe('switchGroup 换群时当前对话跟着换', () => {
  it('切到空群：当前对话清空', () => {
    const state = createGroupState();
    createGroup(state, { id: 'g-old', name: '老群', members: [] });
    createGroup(state, { id: 'g-empty', name: '空群', members: [] });
    createSession(state, { id: 's-old', groupId: 'g-old', updatedAt: 5 });
    switchGroup(state, 'g-old');
    expect(state.currentSessionId).toBe('s-old');
    expect(switchGroup(state, 'g-empty')?.id).toBe('g-empty');
    expect(state.activeGroupId).toBe('g-empty');
    expect(state.currentSessionId).toBe('');
  });

  it('切到有对话的群：取那个群最近更新、没归档的一条', () => {
    const state = createGroupState();
    createGroup(state, { id: 'g-one', name: '一群', members: [] });
    createGroup(state, { id: 'g-two', name: '二群', members: [] });
    createSession(state, { id: 's-1', groupId: 'g-two', updatedAt: 1 });
    createSession(state, { id: 's-2', groupId: 'g-two', updatedAt: 9 });
    createSession(state, { id: 's-3', groupId: 'g-two', updatedAt: 20 }).archived = true;
    createSession(state, { id: 's-other', groupId: 'g-one', updatedAt: 30 });
    switchGroup(state, 'g-two');
    expect(state.currentSessionId).toBe('s-2');
    // 切到不存在的群：什么都不动。
    expect(switchGroup(state, 'g-none')).toBeNull();
    expect(state.activeGroupId).toBe('g-two');
    expect(state.currentSessionId).toBe('s-2');
  });
});

/** 假上下文：记下推出去的群状态帧，把命令同步派给群服务。 */
function harness() {
  const listeners = new Map<string, Set<(payload: Payload) => void>>();
  const views: StateView[] = [];
  const store = {
    load: () => ({
      groups: [
        {
          id: 'g-a',
          name: '甲群',
          roles: ['管家'],
          roster: [{ id: 'feng' }],
          createdAt: 1,
          updatedAt: 9,
        },
      ],
      sessions: [
        {
          id: 's-a',
          groupId: 'g-a',
          title: '甲会话',
          titleSource: 'renamed',
          archived: false,
          createdAt: 1,
          updatedAt: 2,
        },
      ],
      messages: [
        {
          id: 'm-a',
          sessionId: 's-a',
          groupId: 'g-a',
          text: '甲会话的话',
          memberId: 'user',
          role: 'user',
          at: 1,
          seq: 1,
          extra: {},
        },
      ],
      extras: [],
    }),
    putGroup: () => undefined,
    putSession: () => undefined,
    putMessage: () => undefined,
    putExtra: () => undefined,
  };
  const ctx = {
    'groups:store': store,
    reflect: {
      get(name: string) {
        throw new Error(`no service ${name}`);
      },
    },
    on(event: string, listener: (payload: Payload) => void): () => boolean {
      const set = listeners.get(event) ?? new Set();
      set.add(listener);
      listeners.set(event, set);
      return () => set.delete(listener);
    },
    emit(event: string, payload: Payload) {
      const stateView = payload['state'];
      if (event === 'groups/state' && typeof stateView === 'object' && stateView !== null) {
        views.push(stateView);
      }
      for (const listener of [...(listeners.get(event) ?? [])]) listener(payload);
    },
    effect(callback: () => (() => void) | void) {
      const dispose = callback();
      return typeof dispose === 'function' ? dispose : () => undefined;
    },
  };
  return {
    ctx,
    state: (): StateView => views.at(-1) ?? {},
    command: (payload: Payload) => ctx.emit('groups/command', payload),
  };
}

describe('后台 groupsCommand 换群推出的状态带上新的当前对话', () => {
  it('createGroup 再 switchGroup 切到新建空群：推出的不是上一个群的对话、消息页是空的', async () => {
    const h = harness();
    await groupsServer.default(h.ctx, {});
    h.command({ op: 'switchGroup', groupId: 'g-a' });
    expect(h.state().sessionId).toBe('s-a');
    h.command({ op: 'createGroup', id: 'g-new', name: '新群', members: [] });
    h.command({ op: 'switchGroup', groupId: 'g-new' });
    expect(h.state().activeGroupId).toBe('g-new');
    // 推出的会话号对不上任何对话（空群），界面据此清掉上一个群的对话。
    expect(h.state().sessionId).not.toBe('s-a');
    expect(h.state().page?.messages ?? []).toEqual([]);
  });

  it('再切回有对话的群：推出的当前对话是那个群最近的一条，带它的消息', async () => {
    const h = harness();
    await groupsServer.default(h.ctx, {});
    h.command({ op: 'createGroup', id: 'g-new', name: '新群', members: [] });
    h.command({ op: 'switchGroup', groupId: 'g-new' });
    h.command({ op: 'switchGroup', groupId: 'g-a' });
    expect(h.state().activeGroupId).toBe('g-a');
    expect(h.state().sessionId).toBe('s-a');
    expect(h.state().page?.messages?.map((item) => item.text)).toEqual(['甲会话的话']);
  });
});
