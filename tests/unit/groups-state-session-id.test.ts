/**
 * 会话状态命令认请求里的会话号：发 {op:'state', sessionId} 回来的是那个会话的状态和消息；
 * 不带会话号时照旧回当前群（activeGroupId），不改以前的用法。
 */
import { describe, expect, it } from 'vitest';

const groupsServer = (await import('../../plugins/groups/server/index.mjs')) as unknown as {
  default: (ctx: unknown, resources: Record<string, unknown>) => Promise<void>;
};

type Payload = Record<string, unknown>;

interface StateView {
  sessionId?: string;
  activeGroupId?: string;
  /** 状态里只带最新一页消息（page.messages），整份时间线只在 listMessages 命令的回包里给。 */
  page?: { messages?: { id: string; text: string }[] };
}

/** 假上下文：记下发出去的事件、把命令同步派给群服务；群服务直接取 ctx['groups:store']。 */
function harness(store: Record<string, unknown>) {
  const listeners = new Map<string, Set<(payload: Payload) => void>>();
  const emitted: { type: string; payload: Payload }[] = [];
  /** 推出来的群状态帧，按先后排着。 */
  const views: StateView[] = [];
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
      emitted.push({ type: event, payload });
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
  /** 最近一帧群状态的 state：命令处理完都会推一帧。 */
  const state = (): StateView => views.at(-1) ?? {};
  const command = (payload: Payload) => ctx.emit('groups/command', payload);
  return { ctx, state, command };
}

/** 单测里的假库：两个群、各一个会话，会话里各有一句话；最近有动静的是甲群。 */
function memoryStore() {
  return {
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
        {
          id: 'g-b',
          name: '乙群',
          roles: ['管家'],
          roster: [{ id: 'feng' }],
          createdAt: 2,
          updatedAt: 3,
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
        {
          id: 's-b',
          groupId: 'g-b',
          title: '乙会话',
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
        {
          id: 'm-b',
          sessionId: 's-b',
          groupId: 'g-b',
          text: '乙会话的话',
          memberId: 'user',
          role: 'user',
          at: 2,
          seq: 2,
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
}

async function started() {
  const h = harness(memoryStore());
  await groupsServer.default(h.ctx, {});
  return h;
}

describe('会话状态命令认请求里的会话号', () => {
  it('带会话号：回那个会话的状态和消息，当前群不变', async () => {
    const { state, command } = await started();
    command({ op: 'state', sessionId: 's-b' });

    const latest = state();
    expect(latest.sessionId).toBe('s-b');
    expect(latest.activeGroupId).toBe('g-a');
    expect(latest.page?.messages?.map((item) => item.text)).toEqual(['乙会话的话']);
  });

  it('带当前群的会话号：回的也是自己的消息，不串到别的会话', async () => {
    const { state, command } = await started();
    command({ op: 'state', sessionId: 's-a' });

    const latest = state();
    expect(latest.sessionId).toBe('s-a');
    expect(latest.page?.messages?.map((item) => item.text)).toEqual(['甲会话的话']);
  });

  it('不带会话号：照旧用当前群', async () => {
    const h = await started();
    h.command({ op: 'state' });

    const latest = h.state();
    expect(latest.sessionId).toBe('g-a');
    expect(latest.activeGroupId).toBe('g-a');
    // 当前群号不是会话号，消息里没有它的一份：和以前一样是空的。
    expect(latest.page?.messages).toEqual([]);
  });

  it('会话号是空串：也照旧用当前群', async () => {
    const { state, command } = await started();
    command({ op: 'state', sessionId: '' });

    expect(state().sessionId).toBe('g-a');
  });
});
