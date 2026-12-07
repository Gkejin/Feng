import { describe, expect, it } from 'vitest';

const { archiveSession, createGroup, createGroupState, createSession, restoreSession } =
  await import('../../plugins/groups/state.mjs');

const groupsServer = (await import('../../plugins/groups/server/index.mjs')) as unknown as {
  default: (ctx: unknown, resources: Record<string, unknown>) => Promise<void>;
};

interface Emitted {
  type: string;
  payload: Record<string, unknown>;
}

function harness() {
  const listeners = new Map<string, Set<(payload: Record<string, unknown>) => void>>();
  const emitted: Emitted[] = [];
  const ctx = {
    on(event: string, listener: (payload: Record<string, unknown>) => void) {
      const set = listeners.get(event) ?? new Set();
      set.add(listener);
      listeners.set(event, set);
      return () => set.delete(listener);
    },
    emit(event: string, payload: Record<string, unknown>) {
      emitted.push({ type: event, payload });
      for (const listener of [...(listeners.get(event) ?? [])]) listener(payload);
    },
    effect(callback: () => (() => void) | void) {
      const dispose = callback();
      return typeof dispose === 'function' ? dispose : () => undefined;
    },
  };
  return { ctx, of: (type: string) => emitted.filter((event) => event.type === type) };
}

/** 发一句让 claude 开始回话，拿到会话号。 */
async function conversation() {
  const { ctx, of } = harness();
  await groupsServer.default(ctx, {});
  ctx.emit('groups/command', { op: 'createGroup', id: 'g', name: '群', members: ['claude'] });
  ctx.emit('groups/command', { op: 'send', groupId: 'g', text: '你好' });
  const prompt: Record<string, unknown> = of('acp/command').at(-1)?.payload ?? {};
  return { ctx, of, prompt, conversationId: String(prompt['conversationId']) };
}

function finishTurn(
  ctx: ReturnType<typeof harness>['ctx'],
  prompt: Record<string, unknown>,
  conversationId: string,
) {
  ctx.emit('member/attention', {
    memberId: 'claude',
    sessionId: String(prompt['sessionId']),
    conversationId,
    round: 1,
    reason: 'completed',
    title: '成员已完成',
    body: '',
    taskComplete: true,
  });
}

function lastView(of: (type: string) => Emitted[]): Record<string, unknown> {
  return (of('groups/state').at(-1)?.payload['state'] ?? {}) as Record<string, unknown>;
}

function sessionArchived(view: Record<string, unknown>, id: string): unknown {
  const sessions = (view['sessions'] ?? []) as Record<string, unknown>[];
  return sessions.find((session) => session['id'] === id)?.['archived'];
}

describe('归档与回话冲突', () => {
  it('成员还在回话时归档被拒，明确说出原因', async () => {
    const { ctx, of, conversationId } = await conversation();
    ctx.emit('groups/command', { op: 'archiveSession', sessionId: conversationId });
    const view = lastView(of);
    const notice = view['memberNotice'] as Record<string, unknown> | null;
    expect(notice?.['text']).toBe('这个对话还有成员在回话，等回完或先停下再归档');
    expect(sessionArchived(view, conversationId)).not.toBe(true);
  });

  it('成员回完后能归档', async () => {
    const { ctx, of, prompt, conversationId } = await conversation();
    finishTurn(ctx, prompt, conversationId);
    ctx.emit('groups/command', { op: 'archiveSession', sessionId: conversationId });
    expect(sessionArchived(lastView(of), conversationId)).toBe(true);
  });

  it('没归档的对话调 restoreSession 后 updatedAt 不变', () => {
    const state = createGroupState();
    createGroup(state, { id: 'g', name: '群' });
    const session = createSession(state, { id: 's1', appTitle: '没归档' });
    session.updatedAt = 1000;
    restoreSession(state, 's1');
    expect(session.updatedAt).toBe(1000);
    expect(session.archived).not.toBe(true);
  });

  it('归档过的对话恢复照旧', () => {
    const state = createGroupState();
    createGroup(state, { id: 'g', name: '群' });
    const session = createSession(state, { id: 's1', appTitle: '归档过' });
    expect(archiveSession(state, 's1')?.archived).toBe(true);
    expect(restoreSession(state, 's1')?.archived).toBe(false);
    expect(session.updatedAt).toBeGreaterThan(0);
  });
});
