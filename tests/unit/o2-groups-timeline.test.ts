import { describe, expect, it } from 'vitest';

const { createGroup, createGroupState, createSession } =
  await import('../../plugins/groups/state.mjs');
const {
  applyMemberUpdate,
  finishMemberTurn,
  memberSessionKey,
  recipientsFor,
  runningMembers,
  sendMessage,
} = await import('../../plugins/groups/timeline.mjs');
const groupsServer = (await import('../../plugins/groups/server/index.mjs')) as unknown as {
  default: (ctx: unknown, resources: Record<string, unknown>) => Promise<void>;
};

/** O2：群聊时间线把成员分片归并、回复落回原会话、拒绝理由回给成员。 */

function seeded() {
  const state = createGroupState();
  createGroup(state, { id: 'g', name: '群', members: ['claude', 'codex'] });
  createSession(state, { id: 'c1', groupId: 'g', appTitle: '会话一' });
  return state;
}

function update(kind: string, text: string, extra: Record<string, unknown> = {}) {
  return {
    conversationId: 'c1',
    sessionId: 'c1~claude',
    memberId: 'claude',
    round: 1,
    kind,
    text,
    ...extra,
  };
}

function roles(state: ReturnType<typeof seeded>) {
  return state.messages.filter((item) => item.sessionId === 'c1').map((item) => item.role);
}

describe('O2 时间线归并', () => {
  it('同一成员同一轮的分片并成一条，别的成员插话不打断，换轮或隔了工具调用另起一条', () => {
    const state = seeded();
    applyMemberUpdate(state, update('message', '你好，'));
    applyMemberUpdate(
      state,
      update('message', '我是乙', { memberId: 'codex', sessionId: 'c1~codex' }),
    );
    const first = applyMemberUpdate(state, update('message', '我先看看。'));
    expect(first?.text).toBe('你好，我先看看。');
    expect(first?.streaming).toBe(true);
    applyMemberUpdate(
      state,
      update('tool_call', JSON.stringify({ toolCallId: 't1', title: '读文件' })),
    );
    applyMemberUpdate(state, update('message', '看完了。'));
    applyMemberUpdate(state, update('message', '下一轮', { round: 2 }));
    expect(roles(state)).toEqual(['message', 'message', 'tool_call', 'message', 'message']);
    expect(
      state.messages.filter((item) => item.role === 'message').map((item) => item.text),
    ).toEqual(['你好，我先看看。', '我是乙', '看完了。', '下一轮']);
  });

  it('同一次工具调用按编号并成一条，状态和输出跟着更新，输出整份替换', () => {
    const state = seeded();
    applyMemberUpdate(
      state,
      update(
        'tool_call',
        JSON.stringify({
          sessionUpdate: 'tool_call',
          toolCallId: 't1',
          kind: 'execute',
          status: 'pending',
          rawInput: { command: 'npm test' },
        }),
      ),
    );
    applyMemberUpdate(
      state,
      update(
        'tool_call',
        JSON.stringify({ toolCallId: 't1', status: 'in_progress', content: [1] }),
      ),
    );
    const done = applyMemberUpdate(
      state,
      update('tool_call', JSON.stringify({ toolCallId: 't1', status: 'completed', content: [2] })),
    );
    expect(state.messages.filter((item) => item.role === 'tool_call')).toHaveLength(1);
    expect(done?.text).toBe('npm test');
    expect(done?.detail).toMatchObject({ status: 'completed', content: [2], kind: 'execute' });
    expect(done?.detail?.['sessionUpdate']).toBeUndefined();
  });

  it('计划和用量每轮只留最新一条；可用命令清单不进时间线；模式切换写成人话', () => {
    const state = seeded();
    applyMemberUpdate(state, update('plan', JSON.stringify({ entries: [{ content: '一' }] })));
    const plan = applyMemberUpdate(
      state,
      update('plan', JSON.stringify({ entries: [{ content: '一' }, { content: '二' }] })),
    );
    expect(plan?.text).toBe('计划 2 步');
    applyMemberUpdate(state, update('usage', JSON.stringify({ used: 10, size: 100 })));
    applyMemberUpdate(state, update('usage', JSON.stringify({ used: 20, size: 100 })));
    expect(
      applyMemberUpdate(
        state,
        update('config', JSON.stringify({ sessionUpdate: 'available_commands_update' })),
      ),
    ).toBeNull();
    const mode = applyMemberUpdate(
      state,
      update(
        'config',
        JSON.stringify({ sessionUpdate: 'current_mode_update', currentModeId: 'plan' }),
      ),
    );
    expect(mode?.text).toBe('切换到「计划」模式');
    expect(roles(state)).toEqual(['plan', 'usage', 'config']);
    expect(state.messages.find((item) => item.role === 'usage')?.text).toBe('对话容量 20/100');
  });

  it('一轮结束：还在长的条目定稿，成员从「在回话」里拿掉', () => {
    const state = seeded();
    const sent = sendMessage(state, { sessionId: 'c1', text: '@claude 在吗' });
    expect(runningMembers(state, 'c1')).toEqual(['claude']);
    applyMemberUpdate(state, update('message', '在'));
    const finished = finishMemberTurn(state, { conversationId: 'c1', memberId: 'claude' });
    expect(finished.items.map((item) => item.streaming)).toEqual([false]);
    expect(runningMembers(state, 'c1')).toEqual([]);
    expect((sent as { text: string } | null)?.text).toBe('在吗');
  });
});

describe('O2 发给谁', () => {
  it('先看点名，再看指定，再找上一个回话的成员，最后是群里第一个成员', () => {
    const state = seeded();
    expect(
      recipientsFor(state, { sessionId: 'c1', groupId: 'g', text: '@codex 你来' }).memberIds,
    ).toEqual(['codex']);
    expect(
      recipientsFor(state, { sessionId: 'c1', groupId: 'g', text: '你来', memberIds: ['codex'] })
        .memberIds,
    ).toEqual(['codex']);
    expect(recipientsFor(state, { sessionId: 'c1', groupId: 'g', text: '你来' }).memberIds).toEqual(
      ['claude'],
    );
    applyMemberUpdate(
      state,
      update('message', '乙在', { memberId: 'codex', sessionId: 'c1~codex' }),
    );
    expect(
      recipientsFor(state, { sessionId: 'c1', groupId: 'g', text: '接着说' }).memberIds,
    ).toEqual(['codex']);
  });

  it('点名在册却不在群里的成员：认出来、拉进群，再把话交给它', () => {
    const state = seeded();
    state.availableMembers = [
      { id: 'marvis', label: 'Marvis' },
      { id: 'feng', label: '风' },
    ];
    const sent = sendMessage(state, { sessionId: 'c1', text: '@Marvis 在吗' });
    expect((sent as { memberIds: string[] } | null)?.memberIds).toEqual(['marvis']);
    expect((sent as { text: string } | null)?.text).toBe('在吗');
    expect(state.groups[0]?.members).toContain('marvis');
    expect(state.groups[0]?.roster).toEqual(
      expect.arrayContaining([expect.objectContaining({ id: 'marvis', label: 'Marvis' })]),
    );
  });

  it('不在册的名字不算点名，正文原样留着，群成员不变', () => {
    const state = seeded();
    state.availableMembers = [{ id: 'marvis', label: 'Marvis' }];
    const parsed = recipientsFor(state, {
      sessionId: 'c1',
      groupId: 'g',
      text: '@路人 在吗',
    });
    expect(parsed.text).toBe('@路人 在吗');
    expect(parsed.memberIds).not.toContain('路人');
    expect(parsed.unresolved).toEqual(['@路人']);
    expect(state.groups[0]?.members).toEqual(['claude', 'codex']);
  });

  it('没有会话就按第一句新开；群里没有成员时什么都不建', () => {
    const state = seeded();
    const sent = sendMessage(state, { groupId: 'g', text: '帮我整理一下下周的安排' });
    expect((sent as { session: { title: string } } | null)?.session.title).toBe(
      '帮我整理一下下周的安排',
    );
    expect((sent as { message: unknown } | null)?.message).toMatchObject({
      role: 'user',
      memberId: 'user',
    });
    createGroup(state, { id: 'empty', name: '空群' });
    const before = state.sessions.length;
    expect(sendMessage(state, { groupId: 'empty', text: '有人吗' })).toBeNull();
    expect(state.sessions).toHaveLength(before);
    expect(sendMessage(state, { sessionId: 'c1', text: '   ' })).toBeNull();
  });
});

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
  return { ctx, emitted, of: (type: string) => emitted.filter((event) => event.type === type) };
}

describe('O2 群服务接线', () => {
  it('发话经 ACP 命令交给成员，回复落回同一个会话，完成后不再算在回话', async () => {
    const { ctx, of } = harness();
    await groupsServer.default(ctx, {});
    ctx.emit('groups/command', { op: 'createGroup', id: 'g', name: '群', members: ['claude'] });
    ctx.emit('groups/command', { op: 'send', groupId: 'g', text: '你好' });
    const prompt = of('acp/command').at(-1)?.payload ?? {};
    const conversationId = String(prompt['conversationId']);
    expect(prompt).toMatchObject({
      op: 'prompt',
      memberId: 'claude',
      sessionId: memberSessionKey(conversationId, 'claude'),
      text: '你好',
    });
    expect(of('groups/timeline').at(-1)?.payload).toMatchObject({
      sessionId: conversationId,
      running: ['claude'],
    });

    for (const text of ['在的，', '有什么要做？']) {
      ctx.emit('member/update', {
        memberId: 'claude',
        sessionId: String(prompt['sessionId']),
        conversationId,
        round: 1,
        kind: 'message',
        text,
      });
    }
    const latest = of('groups/timeline').at(-1)?.payload ?? {};
    const items = latest['items'] as Record<string, unknown>[];
    expect(items[0]).toMatchObject({ sessionId: conversationId, text: '在的，有什么要做？' });
    const stateEvents = of('groups/state').length;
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
    expect(of('groups/timeline').at(-1)?.payload['running']).toEqual([]);
    expect(of('groups/state').length).toBe(stateEvents + 1);
  });

  it('停止只发给这个会话里还在回话的成员', async () => {
    const { ctx, of } = harness();
    await groupsServer.default(ctx, {});
    ctx.emit('groups/command', {
      op: 'createGroup',
      id: 'g',
      name: '群',
      members: ['claude', 'codex'],
    });
    ctx.emit('groups/command', { op: 'createSession', id: 'c9', groupId: 'g', appTitle: '会话' });
    ctx.emit('groups/command', { op: 'send', sessionId: 'c9', text: '@codex 停一下试试' });
    ctx.emit('groups/command', { op: 'cancel', sessionId: 'c9' });
    expect(of('acp/command').at(-1)?.payload).toMatchObject({
      op: 'cancel',
      memberId: 'codex',
      sessionId: 'c9~codex',
    });
  });

  it('拒绝时写的理由作为下一句话发回给提这件事的成员', async () => {
    const { ctx, of } = harness();
    await groupsServer.default(ctx, {});
    ctx.emit('groups/command', { op: 'createGroup', id: 'g', name: '群', members: ['claude'] });
    ctx.emit('groups/command', { op: 'createSession', id: 'c2', groupId: 'g', appTitle: '会话' });
    ctx.emit('member/update', {
      memberId: 'claude',
      sessionId: 'c2~claude',
      conversationId: 'c2',
      round: 1,
      kind: 'tool_call',
      text: JSON.stringify({
        toolCallId: 't1',
        title: '删除构建目录',
        approvalId: 'ap-1',
        approval: 'pending',
      }),
    });
    ctx.emit('approvals/decision', { approvalId: 'ap-1', allowed: false, reason: '先备份再删' });
    expect(of('acp/command').at(-1)?.payload).toMatchObject({
      op: 'prompt',
      memberId: 'claude',
      sessionId: 'c2~claude',
      conversationId: 'c2',
      text: '我没有批准「删除构建目录」。理由：先备份再删',
    });
    const items = of('groups/timeline').at(-1)?.payload['items'] as Record<string, unknown>[];
    expect(items[0]).toMatchObject({ role: 'user', text: '先备份再删' });
    expect(items[0]?.['detail']).toMatchObject({
      replyTo: { approvalId: 'ap-1', title: '删除构建目录' },
    });
    ctx.emit('approvals/decision', { approvalId: 'ap-1', allowed: true, reason: '批准也写了理由' });
    expect(of('acp/command')).toHaveLength(1);
  });
});
