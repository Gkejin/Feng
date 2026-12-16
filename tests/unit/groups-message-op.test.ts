import { describe, expect, it } from 'vitest';

const groupsServer = (await import('../../plugins/groups/server/index.mjs')) as unknown as {
  default: (ctx: unknown, resources: Record<string, unknown>) => Promise<void>;
};

/** op:'message' 只写还活着的会话：已删和没建过的会话回失败，不落孤儿消息。 */

interface Emitted {
  type: string;
  payload: Record<string, unknown>;
}
type Ctx = ReturnType<typeof harness>['ctx'];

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

async function conversation() {
  const { ctx, of } = harness();
  await groupsServer.default(ctx, {});
  ctx.emit('groups/command', { op: 'createGroup', id: 'g', name: '群', members: ['claude'] });
  ctx.emit('groups/command', { op: 'send', groupId: 'g', text: '原来的话' });
  const prompt = of('acp/command').at(-1)?.payload ?? {};
  return { ctx, of, prompt, conversationId: String(prompt['conversationId']) };
}

function finishTurn(ctx: Ctx, prompt: Record<string, unknown>, conversationId: string) {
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

function lastState(of: (type: string) => Emitted[]) {
  return (of('groups/state').at(-1)?.payload?.['state'] ?? {}) as {
    sendError?: string;
    historyMatches?: unknown[];
  };
}

function messagesOf(ctx: Ctx, of: (type: string) => Emitted[], sessionId: string) {
  ctx.emit('groups/command', { op: 'listMessages', sessionId });
  return (of('groups/state').at(-1)?.payload?.['messages'] ?? []) as {
    text: string;
  }[];
}

describe('群 message 命令的会话校验', () => {
  it('彻底删掉的会话再来一条 message 时回失败，不写孤儿消息', async () => {
    const { ctx, of, prompt, conversationId } = await conversation();
    finishTurn(ctx, prompt, conversationId);
    // 永久删除只在归档里做（G3）：先归档再删。
    ctx.emit('groups/command', { op: 'archiveSession', sessionId: conversationId });
    ctx.emit('groups/command', { op: 'purgeSession', sessionId: conversationId });
    const timelineCount = of('groups/timeline').length;

    ctx.emit('groups/command', {
      op: 'message',
      sessionId: conversationId,
      memberId: 'app',
      text: '已删会话的迟到消息',
      at: Date.now(),
    });

    expect(lastState(of).sendError).toContain('会话不存在或已删除');
    expect(of('groups/timeline')).toHaveLength(timelineCount);
    expect(messagesOf(ctx, of, conversationId)).toEqual([]);
    ctx.emit('groups/command', { op: 'searchHistory', keyword: '已删会话的迟到消息' });
    expect(lastState(of).historyMatches ?? []).toEqual([]);
  });

  it('没建过的会话 id 发 message 也回失败，不静默写进去', async () => {
    const { ctx, of } = harness();
    await groupsServer.default(ctx, {});
    const timelineCount = of('groups/timeline').length;

    ctx.emit('groups/command', {
      op: 'message',
      sessionId: 'never-created',
      memberId: 'app',
      text: '不存在会话的消息',
      at: Date.now(),
    });

    expect(lastState(of).sendError).toContain('会话不存在或已删除');
    expect(of('groups/timeline')).toHaveLength(timelineCount);
    expect(messagesOf(ctx, of, 'never-created')).toEqual([]);
  });

  it('正常会话的 message 照旧写进去', async () => {
    const { ctx, of, conversationId } = await conversation();

    ctx.emit('groups/command', {
      op: 'message',
      sessionId: conversationId,
      memberId: 'app',
      text: '系统写入的话',
      at: Date.now(),
    });

    expect(messagesOf(ctx, of, conversationId).map((item) => item.text)).toContain('系统写入的话');
  });
});
