import { describe, expect, it } from 'vitest';

const groupsServer = (await import('../../plugins/groups/server/index.mjs')) as unknown as {
  default: (ctx: unknown, resources: Record<string, unknown>) => Promise<void>;
};

/** 迟到的成员事件不能把彻底删掉的会话和消息写回内存、搜索。 */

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

async function conversation() {
  const { ctx, of } = harness();
  await groupsServer.default(ctx, {});
  ctx.emit('groups/command', { op: 'createGroup', id: 'g', name: '群', members: ['claude'] });
  ctx.emit('groups/command', { op: 'send', groupId: 'g', text: '要被删掉的原话' });
  const prompt = of('acp/command').at(-1)?.payload ?? {};
  const conversationId = String(prompt['conversationId']);
  return { ctx, of, prompt, conversationId };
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

describe('purge 后迟到的成员事件', () => {
  it('已删会话的迟到 member/update 不再把消息写回内存或搜索', async () => {
    const { ctx, of, prompt, conversationId } = await conversation();
    ctx.emit('member/update', {
      memberId: 'claude',
      sessionId: String(prompt['sessionId']),
      conversationId,
      round: 1,
      kind: 'message',
      text: '第一句',
    });
    finishTurn(ctx, prompt, conversationId);

    // 永久删除只在归档里做（G3）：先归档再删。
    ctx.emit('groups/command', { op: 'archiveSession', sessionId: conversationId });
    ctx.emit('groups/command', { op: 'purgeSession', sessionId: conversationId });

    // 迟到的成员事件，仍指着刚彻底删掉的会话。
    ctx.emit('member/update', {
      memberId: 'claude',
      sessionId: String(prompt['sessionId']),
      conversationId,
      round: 2,
      kind: 'message',
      text: '迟到复活的话',
    });

    // 搜索里没有这句迟到的话。
    ctx.emit('groups/command', { op: 'searchHistory', keyword: '迟到复活的话' });
    expect(
      (of('groups/state').at(-1)?.payload?.['state'] as { historyMatches?: unknown[] } | undefined)
        ?.historyMatches ?? [],
    ).toEqual([]);

    // 内存里也没有：会话没被重建，消息没落回去。
    ctx.emit('groups/command', { op: 'listMessages', sessionId: conversationId });
    const messages = (of('groups/state').at(-1)?.payload?.['messages'] ?? []) as {
      text: string;
    }[];
    expect(messages.map((item) => item.text)).not.toContain('迟到复活的话');
    expect(messages.map((item) => item.text)).not.toContain('第一句');
  });
});
