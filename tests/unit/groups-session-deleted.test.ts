import { describe, expect, it } from 'vitest';
import { GROUPS_SESSION_DELETED_EVENT, parseGroupsSessionDeletedEvent } from '@feng/contracts';

const groupsServer = (await import('../../plugins/groups/server/index.mjs')) as unknown as {
  default: (ctx: unknown, resources: Record<string, unknown>) => Promise<void>;
};

/** 删会话广播：彻底删掉一个会话后发一次「会话已删」事件，别的插件自己清自己的文件和登记。 */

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

/** 发一句、成员回完，拿到这个新会话的编号和成员会话编号。 */
async function conversation() {
  const { ctx, of } = harness();
  await groupsServer.default(ctx, {});
  ctx.emit('groups/command', { op: 'createGroup', id: 'g', name: '群', members: ['claude'] });
  ctx.emit('groups/command', { op: 'send', groupId: 'g', text: '你好' });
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

describe('删会话广播', () => {
  it('彻底删掉一个会话后发一次事件，载荷带会话编号和里面说过话的成员', async () => {
    const { ctx, of, prompt, conversationId } = await conversation();
    ctx.emit('member/update', {
      memberId: 'claude',
      sessionId: String(prompt['sessionId']),
      conversationId,
      round: 1,
      kind: 'message',
      text: '在的',
    });
    finishTurn(ctx, prompt, conversationId);

    // 永久删除只在归档里做（G3）：先归档再删。
    ctx.emit('groups/command', { op: 'archiveSession', sessionId: conversationId });
    ctx.emit('groups/command', { op: 'purgeSession', sessionId: conversationId });

    const deleted = of(GROUPS_SESSION_DELETED_EVENT);
    expect(deleted).toHaveLength(1);
    expect(deleted[0]?.payload).toMatchObject({
      type: GROUPS_SESSION_DELETED_EVENT,
      pluginId: 'groups',
      sessionId: conversationId,
      memberIds: ['claude'],
    });
    // 载荷过得了契约守卫：别的插件按这份形状认事件。
    expect(parseGroupsSessionDeletedEvent(deleted[0]?.payload)).toMatchObject({
      sessionId: conversationId,
      memberIds: ['claude'],
    });
  });

  it('成员还在回话、删不成时不发事件，会话也还在', async () => {
    const { ctx, of, conversationId } = await conversation();
    // 永久删除只在归档里做（G3）：先归档再删。
    ctx.emit('groups/command', { op: 'archiveSession', sessionId: conversationId });
    ctx.emit('groups/command', { op: 'purgeSession', sessionId: conversationId });
    expect(of(GROUPS_SESSION_DELETED_EVENT)).toHaveLength(0);

    // 没有这个会话也是删不成，一样不发。
    ctx.emit('groups/command', { op: 'purgeSession', sessionId: 'no-such-session' });
    expect(of(GROUPS_SESSION_DELETED_EVENT)).toHaveLength(0);
  });

  it('清空「最近删除」时每个被彻底删掉的会话各发一次', async () => {
    const { ctx, of, prompt, conversationId } = await conversation();
    finishTurn(ctx, prompt, conversationId);
    ctx.emit('groups/command', { op: 'trashSession', sessionId: conversationId });
    ctx.emit('groups/command', { op: 'emptyTrash' });

    const deleted = of(GROUPS_SESSION_DELETED_EVENT);
    expect(deleted).toHaveLength(1);
    expect(deleted[0]?.payload['sessionId']).toBe(conversationId);
  });
});
