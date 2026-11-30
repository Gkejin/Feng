import { describe, expect, it } from 'vitest';

const { createGroupState } = await import('../../plugins/groups/state.mjs');
const { editQueued, enqueue, moveQueued, putBack, queueView, takeQueued } =
  await import('../../plugins/groups/queue.mjs');
const groupsServer = (await import('../../plugins/groups/server/index.mjs')) as unknown as {
  default: (ctx: unknown, resources: Record<string, unknown>) => Promise<void>;
};

function harness() {
  const listeners = new Map<string, Set<(payload: Record<string, unknown>) => void>>();
  const emitted: { type: string; payload: Record<string, unknown> }[] = [];
  const ctx = {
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
  return { ctx, of: (type: string) => emitted.filter((event) => event.type === type) };
}

/** 起一个群、一个会话，先发一句让成员在回话。 */
async function started() {
  const { ctx, of } = harness();
  await groupsServer.default(ctx, {});
  ctx.emit('groups/command', { op: 'createGroup', id: 'g', name: '群', members: ['claude'] });
  ctx.emit('groups/command', { op: 'createSession', id: 'c1', groupId: 'g', appTitle: '会话' });
  ctx.emit('groups/command', { op: 'send', sessionId: 'c1', text: '先做这个' });
  const prompts = () => of('acp/command').filter((event) => event.payload['op'] === 'prompt');
  const texts = () => prompts().map((event) => event.payload['text']);
  const queue = () =>
    (of('groups/state').at(-1)?.payload['state'] as Record<string, unknown>)['queue'] as {
      id: string;
      text: string;
    }[];
  const done = (reason = 'completed', round = 1) => {
    ctx.emit('member/attention', {
      memberId: 'claude',
      sessionId: 'c1~claude',
      conversationId: 'c1',
      round,
      reason,
      title: '',
      body: '',
    });
  };
  return { ctx, prompts, texts, queue, done };
}

describe('S19 排队等发：纯逻辑', () => {
  it('先排的先发；挪位、改、拿出、放回都认编号，各会话分开排', () => {
    const state = createGroupState();
    const first = enqueue(state, { sessionId: 'c1', text: '第一句' });
    const second = enqueue(state, { sessionId: 'c1', text: '第二句' });
    enqueue(state, { sessionId: 'c2', text: '别的会话' });
    expect(queueView(state, 'c1').map((item) => item.text)).toEqual(['第一句', '第二句']);
    expect(moveQueued(state, 'c1', second.id, 0)).toBe(true);
    expect(moveQueued(state, 'c1', second.id, 5)).toBe(false);
    expect(editQueued(state, 'c1', first.id, '  ')).toBe(false);
    expect(editQueued(state, 'c1', first.id, '第一句改过')).toBe(true);
    expect(queueView(state, 'c1').map((item) => item.text)).toEqual(['第二句', '第一句改过']);
    const taken = takeQueued(state, 'c1');
    expect(taken?.record.text).toBe('第二句');
    if (taken !== null) putBack(state, 'c1', taken);
    expect(queueView(state, 'c1').map((item) => item.text)).toEqual(['第二句', '第一句改过']);
    expect(takeQueued(state, 'c1', 'q-没有这条')).toBeNull();
    expect(queueView(state, 'c2')).toHaveLength(1);
  });
});

describe('S19 排队等发：群服务', () => {
  it('有成员在回话时排着，回完了按顺序一句句发', async () => {
    const { ctx, texts, queue, done } = await started();
    ctx.emit('groups/command', { op: 'enqueue', sessionId: 'c1', text: '再做那个' });
    ctx.emit('groups/command', { op: 'enqueue', sessionId: 'c1', text: '最后收尾' });
    expect(texts()).toEqual(['先做这个']);
    expect(queue()).toMatchObject([{ text: '再做那个' }, { text: '最后收尾' }]);
    done();
    expect(texts()).toEqual(['先做这个', '再做那个']);
    expect(queue()).toMatchObject([{ text: '最后收尾' }]);
    done();
    expect(texts()).toEqual(['先做这个', '再做那个', '最后收尾']);
    expect(queue()).toEqual([]);
  });

  it('停下了不自动发；现在就发、改、删、挪都认编号', async () => {
    const { ctx, texts, queue, done } = await started();
    ctx.emit('groups/command', { op: 'enqueue', sessionId: 'c1', text: '甲' });
    ctx.emit('groups/command', { op: 'enqueue', sessionId: 'c1', text: '乙' });
    done('aborted');
    expect(texts()).toEqual(['先做这个']);
    const [first, second] = queue();
    ctx.emit('groups/command', { op: 'moveQueued', sessionId: 'c1', id: second?.id, to: 0 });
    ctx.emit('groups/command', {
      op: 'editQueued',
      sessionId: 'c1',
      id: first?.id,
      text: '甲改过',
    });
    expect(queue()).toMatchObject([{ text: '乙' }, { text: '甲改过' }]);
    ctx.emit('groups/command', { op: 'removeQueued', sessionId: 'c1', id: second?.id });
    ctx.emit('groups/command', { op: 'sendQueued', sessionId: 'c1', id: first?.id });
    expect(texts()).toEqual(['先做这个', '甲改过']);
    expect(queue()).toEqual([]);
  });

  it('Ctrl+回车不排队：成员手上压着两句时，回完第一句还算在回话，排着的话等两句都回完才发', async () => {
    const { ctx, texts, queue, done } = await started();
    ctx.emit('groups/command', { op: 'send', sessionId: 'c1', text: '插一句' });
    ctx.emit('groups/command', { op: 'enqueue', sessionId: 'c1', text: '排着的' });
    done();
    expect(texts()).toEqual(['先做这个', '插一句']);
    expect(queue()).toMatchObject([{ text: '排着的' }]);
    done();
    expect(texts()).toEqual(['先做这个', '插一句', '排着的']);
  });

  it('排的那一刻没人在回话就直接发，不排进没人来取的队', async () => {
    const { ctx, texts, queue, done } = await started();
    done();
    ctx.emit('groups/command', { op: 'enqueue', sessionId: 'c1', text: '接着说' });
    expect(texts()).toEqual(['先做这个', '接着说']);
    expect(queue()).toEqual([]);
  });

  it('发话带上这个成员在会话里用过的最大轮次，驱动从它后面接着数', async () => {
    const { ctx, prompts, done } = await started();
    expect(prompts().at(-1)?.payload['afterRound']).toBe(0);
    ctx.emit('member/update', {
      memberId: 'claude',
      sessionId: 'c1~claude',
      conversationId: 'c1',
      round: 4,
      kind: 'message',
      text: '重启前那一轮',
    });
    done('completed', 4);
    ctx.emit('groups/command', { op: 'send', sessionId: 'c1', text: '重启后接着说' });
    expect(prompts().at(-1)?.payload['afterRound']).toBe(4);
  });
});
