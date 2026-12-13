/**
 * 帮手小组：成员起不来（aborted 的号不在「在回话」里）时按会话清掉在回话、排着的话照常发出；
 * 「在回话」几分钟没有任何事件只发静默预警，不清在回话、不插话、不放行排队；
 * 会话里一句话都还没有时不显示排队。
 */
import { describe, expect, it, vi } from 'vitest';

const { createGroup, createGroupState, createSession } =
  await import('../../plugins/groups/state.mjs');
const timeline = (await import('../../plugins/groups/timeline.mjs')) as unknown as {
  finishMemberTurn: (state: unknown, input: Record<string, unknown>) => { sessionId: string };
  markRunning: (state: unknown, sessionId: string, memberIds: string[]) => void;
  runningMembers: (state: unknown, sessionId: string) => string[];
};
const groupsServer = (await import('../../plugins/groups/server/index.mjs')) as unknown as {
  default: (ctx: unknown, resources: Record<string, unknown>) => Promise<void>;
};

type Payload = Record<string, unknown>;
type StateView = Record<string, unknown>;
type Item = Record<string, unknown>;

/** 假上下文：记下发出去的事件，服务取不到就抛（和 groups-main-session-mcp.test.ts 一样）。 */
function harness(services: Record<string, unknown> = {}) {
  const listeners = new Map<string, Set<(payload: Payload) => void>>();
  const emitted: { type: string; payload: Payload }[] = [];
  const ctx = {
    // 群服务直接取 ctx['groups:store']（不经 reflect），假上下文照它的形状给一份。
    'groups:store': services['groups:store'],
    reflect: {
      get(name: string) {
        if (name in services) return services[name];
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
      for (const listener of [...(listeners.get(event) ?? [])]) listener(payload);
    },
    effect(callback: () => (() => void) | void) {
      const dispose = callback();
      return typeof dispose === 'function' ? dispose : () => undefined;
    },
  };
  const prompts = () =>
    emitted.filter((event) => event.type === 'acp/command' && event.payload['op'] === 'prompt');
  const state = () =>
    (emitted.filter((event) => event.type === 'groups/state').at(-1)?.payload['state'] ??
      {}) as StateView;
  const items = (sessionId: string) =>
    emitted
      .filter(
        (event) => event.type === 'groups/timeline' && event.payload['sessionId'] === sessionId,
      )
      .flatMap((event) => (event.payload['items'] as Item[] | undefined) ?? []);
  const staleAlerts = () => emitted.filter((event) => event.type === 'groups/running-stale-alert');
  return { ctx, prompts, state, items, staleAlerts };
}

/** 一个群、一个会话，先发一句让 claude 在回话。 */
async function started() {
  const h = harness();
  await groupsServer.default(h.ctx, {});
  h.ctx.emit('groups/command', { op: 'createGroup', id: 'g', name: '群', members: ['claude'] });
  h.ctx.emit('groups/command', { op: 'createSession', id: 'c', groupId: 'g', appTitle: '会话' });
  h.ctx.emit('groups/command', {
    op: 'send',
    sessionId: 'c',
    memberIds: ['claude'],
    text: '第一句',
  });
  return h;
}

describe('成员起不来：在回话按会话清掉，排着的话照常发', () => {
  it('aborted 的成员号不在在回话里：排队那句照常发出去，队列清空', async () => {
    const { ctx, prompts, state } = await started();
    ctx.emit('groups/command', { op: 'enqueue', sessionId: 'c', text: '第二句' });
    expect(state()['running']).toEqual(['claude']);
    expect(state()['queue']).toMatchObject([{ text: '第二句' }]);

    // 驱动报 aborted，成员号对不上在回话里的：这就是「成员起不来」的那种
    ctx.emit('member/attention', {
      conversationId: 'c',
      memberId: 'ghost',
      reason: 'aborted',
      body: '',
    });

    // 排着的那句发出去了；发出去又记成它在回话，所以队列空、第二句有 prompt
    expect(prompts().map((event) => event.payload['text'])).toEqual(['第一句', '第二句']);
    expect(state()['queue']).toEqual([]);
    expect(state()['running']).toEqual(['claude']);
  });

  it('没排着的话时 aborted 带错号：在回话直接清空，不留在排队里', async () => {
    const { ctx, prompts, state } = await started();
    ctx.emit('member/attention', {
      conversationId: 'c',
      memberId: 'ghost',
      reason: 'aborted',
      body: '',
    });

    expect(state()['running']).toEqual([]);
    expect(prompts()).toHaveLength(1);
  });

  it('aborted 没带成员号：finishMemberTurn 按会话把在回话整份清掉', () => {
    const state = createGroupState();
    createGroup(state, { id: 'g', name: '群', members: ['claude', 'codex'] });
    createSession(state, { id: 'c', groupId: 'g' });
    timeline.markRunning(state, 'c', ['claude', 'codex']);

    const finished = timeline.finishMemberTurn(state, { conversationId: 'c', reason: 'aborted' });

    expect(finished.sessionId).toBe('c');
    expect(timeline.runningMembers(state, 'c')).toEqual([]);
  });

  it('带了成员号只减它那一笔，别的成员照旧在回话', () => {
    const state = createGroupState();
    createGroup(state, { id: 'g', name: '群', members: ['claude', 'codex'] });
    createSession(state, { id: 'c', groupId: 'g' });
    timeline.markRunning(state, 'c', ['claude', 'codex']);

    timeline.finishMemberTurn(state, {
      conversationId: 'c',
      memberId: 'claude',
      reason: 'completed',
    });

    expect(timeline.runningMembers(state, 'c')).toEqual(['codex']);
  });
});

describe('在回话静默预警：只提醒不擅自清状态、不插话、不放行排队', () => {
  it('没到 3 分钟不动；到了发预警，在回话不减、对话里不插没接上', async () => {
    vi.useFakeTimers();
    try {
      const { state, items, staleAlerts } = await started();
      expect(state()['running']).toEqual(['claude']);

      vi.advanceTimersByTime(2 * 60 * 1000);
      expect(state()['running']).toEqual(['claude']);
      expect(staleAlerts()).toHaveLength(0);

      vi.advanceTimersByTime(2 * 60 * 1000);

      // 发了预警，载荷齐全
      const alerts = staleAlerts();
      expect(alerts).toHaveLength(1);
      expect(alerts[0]?.payload['conversationId']).toBe('c');
      expect(alerts[0]?.payload['sessionId']).toBe('c');
      expect(alerts[0]?.payload['memberId']).toBe('claude');
      expect(Number(alerts[0]?.payload['silentMs'])).toBeGreaterThanOrEqual(3 * 60 * 1000);
      expect(String(alerts[0]?.payload['message'])).toContain('3 分钟');
      expect(String(alerts[0]?.payload['message'])).toContain('手动停止');

      // 不清在回话、不插没接上
      expect(state()['running']).toEqual(['claude']);
      expect(items('c').filter((item) => String(item['text']).includes('没接上'))).toHaveLength(0);
    } finally {
      vi.clearAllTimers();
      vi.useRealTimers();
    }
  });

  it('预警后 3 分钟内不重复提醒，满 3 分钟再提醒一次', async () => {
    vi.useFakeTimers();
    try {
      const { staleAlerts } = await started();

      vi.advanceTimersByTime(3 * 60 * 1000 + 30_000);
      expect(staleAlerts()).toHaveLength(1);

      // 再过 2 分钟：距上次提醒还不到 3 分钟，不重复
      vi.advanceTimersByTime(2 * 60 * 1000);
      expect(staleAlerts()).toHaveLength(1);

      // 再过 2 分钟：满第二个 3 分钟，再提醒一次
      vi.advanceTimersByTime(2 * 60 * 1000);
      expect(staleAlerts()).toHaveLength(2);
    } finally {
      vi.clearAllTimers();
      vi.useRealTimers();
    }
  });

  it('收到新事件清除预警标记：再满 3 分钟才提醒', async () => {
    vi.useFakeTimers();
    try {
      const { ctx, staleAlerts } = await started();

      vi.advanceTimersByTime(3 * 60 * 1000 + 30_000);
      expect(staleAlerts()).toHaveLength(1);

      // 收到新事件（成员更新），清除预警标记
      ctx.emit('member/update', { sessionId: 'c', text: '块' });

      // 再过 2 分钟：从新事件算还没满 3 分钟，不提醒
      vi.advanceTimersByTime(2 * 60 * 1000);
      expect(staleAlerts()).toHaveLength(1);

      // 再过 2 分钟：从新事件算满 3 分钟，提醒一次
      vi.advanceTimersByTime(2 * 60 * 1000);
      expect(staleAlerts()).toHaveLength(2);
    } finally {
      vi.clearAllTimers();
      vi.useRealTimers();
    }
  });

  it('静默预警不放行排队消息：队列不变、没有额外 prompt、在回话不清', async () => {
    vi.useFakeTimers();
    try {
      const { ctx, prompts, state, staleAlerts } = await started();
      ctx.emit('groups/command', { op: 'enqueue', sessionId: 'c', text: '排队第二句' });
      expect(state()['queue']).toMatchObject([{ text: '排队第二句' }]);

      vi.advanceTimersByTime(4 * 60 * 1000);

      // 发了预警，但排队没被放行、没有额外 prompt、在回话没被清
      expect(staleAlerts().length).toBeGreaterThanOrEqual(1);
      expect(prompts().map((event) => event.payload['text'])).toEqual(['第一句']);
      expect(state()['queue']).toMatchObject([{ text: '排队第二句' }]);
      expect(state()['running']).toEqual(['claude']);
    } finally {
      vi.clearAllTimers();
      vi.useRealTimers();
    }
  });

  it('用户手动停止（aborted 且在回话里）：清在回话并清预警标记，之后不再提醒', async () => {
    vi.useFakeTimers();
    try {
      const { ctx, state, staleAlerts } = await started();

      vi.advanceTimersByTime(3 * 60 * 1000 + 30_000);
      expect(staleAlerts()).toHaveLength(1);
      expect(state()['running']).toEqual(['claude']);

      // 用户点了停止：aborted 且成员在回话里
      ctx.emit('member/attention', {
        conversationId: 'c',
        memberId: 'claude',
        reason: 'aborted',
        body: '用户点了停止',
      });
      expect(state()['running']).toEqual([]);

      // 标记被清除，再推进时间也不重发
      vi.advanceTimersByTime(5 * 60 * 1000);
      expect(staleAlerts()).toHaveLength(1);
    } finally {
      vi.clearAllTimers();
      vi.useRealTimers();
    }
  });
});

describe('会话里还没有消息时不显示排队', () => {
  it('有排队、没消息的会话：推给界面的排队是空的', async () => {
    const groups = [{ id: 'g', name: '群', roles: [], roster: [], createdAt: 1, updatedAt: 1 }];
    const sessions = [
      {
        id: 'empty',
        groupId: 'g',
        title: '新对话',
        titleSource: 'auto',
        archived: false,
        createdAt: 1,
        updatedAt: 1,
      },
      {
        id: 'talked',
        groupId: 'g',
        title: '说过话',
        titleSource: 'auto',
        archived: false,
        createdAt: 1,
        updatedAt: 2,
      },
    ];
    const messages = [
      {
        id: 'm-1',
        sessionId: 'talked',
        groupId: 'g',
        text: '第一句',
        memberId: 'user',
        role: 'user',
        at: 2,
        seq: 1,
        extra: {},
      },
    ];
    const extras = [
      {
        kind: 'queue',
        id: 'empty',
        payload: [{ id: 'q-1', record: { sessionId: 'empty', text: '排着的' } }],
      },
      {
        kind: 'queue',
        id: 'talked',
        payload: [{ id: 'q-2', record: { sessionId: 'talked', text: '也排着的' } }],
      },
    ];
    const store = {
      load: () => ({ groups, sessions, messages, extras }),
      putGroup: () => undefined,
      putSession: () => undefined,
      putMessage: () => undefined,
      putExtra: () => undefined,
    };
    const { ctx, state } = harness({ 'groups:store': store });
    await groupsServer.default(ctx, {});

    ctx.emit('groups/command', { op: 'listMessages', sessionId: 'empty' });
    expect(state()['queue']).toEqual([]);

    ctx.emit('groups/command', { op: 'listMessages', sessionId: 'talked' });
    expect(state()['queue']).toMatchObject([{ text: '也排着的' }]);
  });
});
