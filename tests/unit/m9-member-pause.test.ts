import { describe, expect, it } from 'vitest';

const {
  beginMemberPause,
  createGroupState,
  endMemberPause,
  recordMemberPauseBlocked,
  recordMemberPauseStop,
} = await import('../../plugins/groups/state.mjs');
const groupsServer = (await import('../../plugins/groups/server/index.mjs')) as unknown as {
  default: (ctx: unknown, resources: Record<string, unknown>) => Promise<void>;
};

function harness() {
  const listeners = new Map<string, Set<(payload: Record<string, unknown>) => void>>();
  const emitted: { type: string; payload: Record<string, unknown> }[] = [];
  const ctx = {
    on(event: string, listener: (payload: Record<string, unknown>) => void): () => boolean {
      const set = listeners.get(event) ?? new Set();
      set.add(listener);
      listeners.set(event, set);
      return () => {
        set.delete(listener);
        return true;
      };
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
  return { ctx, emitted, of: (type: string) => emitted.filter((event) => event.type === type) };
}

describe('S29c 单成员这一轮暂停', () => {
  it('恢复提示写时长和期间事件，不自动重启', () => {
    const state = createGroupState();
    beginMemberPause(state, 'claude', 1_000);
    recordMemberPauseStop(state, 'claude');
    recordMemberPauseBlocked(state, 'claude');
    recordMemberPauseBlocked(state, 'claude');
    const ended = endMemberPause(state, 'claude', 1_000 + 12 * 60_000);
    expect(ended).toMatchObject({ durationMs: 12 * 60_000, stoppedRounds: 1, blockedPrompts: 2 });
    expect(ended?.message).toBe(
      'claude已恢复，停了 12 分钟。暂停时那一轮没回完，等着的 2 条现在发给它。',
    );
    expect((state.memberPauses as Map<string, unknown>).size).toBe(0);
    expect(state.memberNotice).toEqual({ id: 1, text: ended?.message });
  });

  it('恢复提示用左栏同一套成员显示名', () => {
    const state = createGroupState();
    state.availableMembers = [{ id: 'fake', label: '假成员（M5）' }];
    beginMemberPause(state, 'fake', 1_000);
    recordMemberPauseStop(state, 'fake');
    expect(endMemberPause(state, 'fake', 2_000)?.message).toBe(
      '假成员（M5）已恢复，停了不到 1 分钟。暂停时那一轮没回完。',
    );
  });

  it('暂停成员后最后一次状态页仍指向当前群会话且不为空', async () => {
    const { ctx, of } = harness();
    await groupsServer.default(ctx, {});
    ctx.emit('groups/command', {
      op: 'createGroup',
      id: 'g',
      name: '单成员群',
      members: ['claude'],
    });
    ctx.emit('groups/command', { op: 'createSession', id: 'c', groupId: 'g', appTitle: '会话' });
    ctx.emit('groups/command', {
      op: 'send',
      sessionId: 'c',
      memberIds: ['claude'],
      text: '先说一句',
    });

    ctx.emit('acp/pause', { paused: true, members: [] });

    const lastState = of('groups/state').at(-1)?.payload['state'] as
      Record<string, unknown> | undefined;
    expect(lastState?.['sessionId']).toBe('c');
    const page = lastState?.['page'] as {
      messages: readonly { readonly sessionId: string }[];
      summary: { readonly count: number; readonly total: number };
    };
    expect(page.summary.count).toBeGreaterThan(0);
    expect(page.messages.length).toBeGreaterThan(0);
    expect(page.messages.every((message) => message.sessionId === 'c')).toBe(true);
    const sessions = lastState?.['sessions'] as readonly {
      readonly id: string;
      readonly groupId: string;
    }[];
    expect(sessions.find((session) => session.id === lastState?.['sessionId'])?.groupId).toBe('g');
  });

  it('只取消目标成员，其他成员继续；暂停期间新消息不发给目标成员', async () => {
    const { ctx, of } = harness();
    await groupsServer.default(ctx, {});
    ctx.emit('groups/command', {
      op: 'createGroup',
      id: 'g',
      name: '双成员群',
      members: ['claude', 'codex'],
    });
    ctx.emit('groups/command', { op: 'createSession', id: 'c', groupId: 'g', appTitle: '会话' });
    ctx.emit('groups/command', {
      op: 'send',
      sessionId: 'c',
      memberIds: ['claude', 'codex'],
      text: '一起看看',
    });
    const prompts = of('acp/command').filter((event) => event.payload['op'] === 'prompt');
    expect(prompts).toHaveLength(2);

    ctx.emit('groups/command', { op: 'pauseMember', memberId: 'claude' });
    expect(of('acp/command').at(-1)?.payload).toMatchObject({
      op: 'pause-member',
      memberId: 'claude',
    });
    expect(of('acp/command').filter((event) => event.payload['op'] === 'kill-parent')).toHaveLength(
      0,
    );
    ctx.emit('member/attention', {
      memberId: 'claude',
      sessionId: 'c~claude',
      conversationId: 'c',
      reason: 'aborted',
      title: '成员已停下',
      body: '这一轮已停止。',
    });
    expect(of('groups/timeline').at(-1)?.payload['running']).toEqual(['codex']);
    const pausedState = of('groups/state').at(-1)?.payload['state'] as Record<string, unknown>;
    const pauses = pausedState['memberPauses'] as readonly {
      memberId: string;
      startedAt: unknown;
      stoppedRounds: number;
      blockedPrompts: number;
    }[];
    expect(pauses).toHaveLength(1);
    expect(pauses[0]).toMatchObject({
      memberId: 'claude',
      stoppedRounds: 0,
      blockedPrompts: 0,
    });
    expect(typeof pauses[0]?.startedAt).toBe('number');

    ctx.emit('groups/command', {
      op: 'send',
      sessionId: 'c',
      memberIds: ['claude', 'codex'],
      text: '只让乙继续',
    });
    const after = of('acp/command')
      .filter((event) => event.payload['op'] === 'prompt')
      .slice(prompts.length);
    expect(after).toHaveLength(2);
    expect(after.map((event) => event.payload['memberId'])).toEqual(['claude', 'codex']);
    expect(after.at(-1)?.payload).toMatchObject({ memberId: 'codex', text: '只让乙继续' });

    ctx.emit('groups/command', { op: 'resumeMember', memberId: 'claude' });
    const resumedState = of('groups/state').at(-1)?.payload['state'] as Record<string, unknown>;
    expect(resumedState['memberPauses']).toEqual([]);
    const notice = resumedState['memberNotice'] as { id: number; text: unknown } | null;
    expect(notice?.id).toBe(1);
    expect(String(notice?.text)).toMatch(/^claude已恢复，停了.*分钟/);
    expect(of('acp/command').filter((event) => event.payload['op'] === 'prompt')).toHaveLength(4);
    expect(of('acp/command').at(-1)?.payload).toMatchObject({
      op: 'resume-member',
      memberId: 'claude',
    });
  });
});
