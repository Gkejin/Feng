import { describe, expect, it } from 'vitest';

const { beginMemberPause, createGroup, createGroupState, createSession } =
  await import('../../plugins/groups/state.mjs');
const { applyMemberUpdate, recipientsFor, sendMessage } =
  await import('../../plugins/groups/timeline.mjs');
const groupsServer = (await import('../../plugins/groups/server/index.mjs')) as unknown as {
  default: (ctx: unknown, resources: Record<string, unknown>) => Promise<void>;
};

type Payload = Record<string, unknown>;

function seeded(available: { id: string; label: string; status?: string }[] = []) {
  const state = createGroupState();
  createGroup(state, { id: 'g', name: '群', members: ['claude', 'codex'] });
  createSession(state, { id: 'c1', groupId: 'g', appTitle: '会话一' });
  state.availableMembers = available;
  return state;
}

function lastPrompt(emitted: { type: string; payload: Payload }[]) {
  return emitted.filter((e) => e.type === 'acp/command' && e.payload['op'] === 'prompt').at(-1)
    ?.payload;
}

async function started(services: Record<string, unknown>) {
  const listeners = new Map<string, Set<(payload: Payload) => void>>();
  const emitted: { type: string; payload: Payload }[] = [];
  const ctx = {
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
  await groupsServer.default(ctx, {});
  ctx.emit('groups/command', {
    op: 'createGroup',
    id: 'g',
    name: '群',
    members: ['claude', 'codex'],
  });
  ctx.emit('groups/command', { op: 'createSession', id: 'c', groupId: 'g', appTitle: '会话' });
  ctx.emit('member-registry/state', {
    members: [
      { id: 'claude', label: 'Claude' },
      { id: 'codex', label: 'Codex' },
      { id: 'feng', label: '风' },
      { id: 'antigravity', label: 'Antigravity' },
    ],
  });
  return { ctx, emitted };
}

describe('没点名时按派活配置的默认成员派活', () => {
  it('没点名发给风，并照点名的做法把它拉进群', () => {
    const state = seeded([
      { id: 'claude', label: 'Claude' },
      { id: 'codex', label: 'Codex' },
      { id: 'feng', label: '风' },
    ]);
    const got = recipientsFor(state, {
      sessionId: 'c1',
      groupId: 'g',
      text: '帮我看看',
      chatDefaultTarget: 'feng',
    });
    expect(got.memberIds).toEqual(['feng']);
    expect(got.text).toBe('帮我看看');
    expect(state.groups[0]?.members).toContain('feng');
    expect(state.groups[0]?.roster).toEqual(
      expect.arrayContaining([expect.objectContaining({ id: 'feng', label: '风' })]),
    );
  });

  it('点了名照点名发，不用默认成员', () => {
    const state = seeded([
      { id: 'claude', label: 'Claude' },
      { id: 'feng', label: '风' },
    ]);
    const got = recipientsFor(state, {
      sessionId: 'c1',
      groupId: 'g',
      text: '@claude 看看',
      chatDefaultTarget: 'feng',
    });
    expect(got.memberIds).toEqual(['claude']);
    expect(got.text).toBe('看看');
    expect(state.groups[0]?.members).not.toContain('feng');
  });

  it('给了 memberIds 就按调用方给的发，不用默认成员', () => {
    const state = seeded([{ id: 'feng', label: '风' }]);
    const got = recipientsFor(state, {
      sessionId: 'c1',
      groupId: 'g',
      text: '帮我看看',
      memberIds: ['codex'],
      chatDefaultTarget: 'feng',
    });
    expect(got.memberIds).toEqual(['codex']);
  });

  it('默认成员不在岗时退到上一个回话的', () => {
    const state = seeded([
      { id: 'claude', label: 'Claude' },
      { id: 'codex', label: 'Codex' },
    ]);
    applyMemberUpdate(state, {
      conversationId: 'c1',
      sessionId: 'c1~claude',
      memberId: 'claude',
      round: 1,
      kind: 'message',
      text: '上次是我回的',
    });
    const got = recipientsFor(state, {
      sessionId: 'c1',
      groupId: 'g',
      text: '接着说',
      chatDefaultTarget: 'feng',
    });
    expect(got.memberIds).toEqual(['claude']);
  });

  it('默认成员不在岗、也没人回过时退到群里第一个成员', () => {
    const state = seeded();
    const got = recipientsFor(state, {
      sessionId: 'c1',
      groupId: 'g',
      text: '有人吗',
      chatDefaultTarget: 'feng',
    });
    expect(got.memberIds).toEqual(['claude']);
  });

  it('默认成员被暂停时不选它，退到下一个在岗的', () => {
    const state = seeded([
      { id: 'claude', label: 'Claude' },
      { id: 'codex', label: 'Codex' },
      { id: 'feng', label: '风' },
    ]);
    beginMemberPause(state, 'feng');
    const got = recipientsFor(state, {
      sessionId: 'c1',
      groupId: 'g',
      text: '帮我看看',
      chatDefaultTarget: 'feng',
    });
    expect(got.memberIds).toEqual(['claude']);
    expect(state.groups[0]?.members).not.toContain('feng');
  });

  it('上一个回话的成员离线时退到下一个在岗的', () => {
    const state = seeded([
      { id: 'claude', label: 'Claude', status: 'offline' },
      { id: 'codex', label: 'Codex' },
    ]);
    applyMemberUpdate(state, {
      conversationId: 'c1',
      sessionId: 'c1~claude',
      memberId: 'claude',
      round: 1,
      kind: 'message',
      text: '上次是我回的',
    });
    const got = recipientsFor(state, {
      sessionId: 'c1',
      groupId: 'g',
      text: '接着说',
      chatDefaultTarget: 'feng',
    });
    expect(got.memberIds).toEqual(['codex']);
  });

  it('群首位离线且没人回过时退到下一个在岗的', () => {
    const state = seeded([
      { id: 'claude', label: 'Claude', status: 'offline' },
      { id: 'codex', label: 'Codex' },
    ]);
    const got = recipientsFor(state, {
      sessionId: 'c1',
      groupId: 'g',
      text: '有人吗',
      chatDefaultTarget: 'feng',
    });
    expect(got.memberIds).toEqual(['codex']);
  });

  it('认不出的点名当场退回，不悄悄发给默认成员', () => {
    const state = seeded([{ id: 'feng', label: '风' }]);
    const before = state.messages.length;
    const sent = sendMessage(state, {
      sessionId: 'c1',
      groupId: 'g',
      text: '@陌生人 看看',
      chatDefaultTarget: 'feng',
    });
    expect(sent).toEqual({ error: '认不出 @陌生人' });
    expect(state.messages).toHaveLength(before);
  });

  it('分工规则改了，下一条就按新值发', async () => {
    const rules = { mainSession: 'claude', chatDefaultTarget: 'feng' };
    const h = await started({
      'dispatch-rules:service': { get: () => rules },
    });
    h.ctx.emit('groups/command', { op: 'send', sessionId: 'c', text: '第一句' });
    expect(lastPrompt(h.emitted)?.['memberId']).toBe('feng');

    rules.chatDefaultTarget = 'antigravity';
    h.ctx.emit('groups/command', { op: 'send', sessionId: 'c', text: '第二句' });
    expect(lastPrompt(h.emitted)?.['memberId']).toBe('antigravity');
  });
});
