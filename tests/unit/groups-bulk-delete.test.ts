import { describe, expect, it } from 'vitest';

const groupsServer = (await import('../../plugins/groups/server/index.mjs')) as unknown as {
  default: (ctx: unknown, resources: Record<string, unknown>) => Promise<void>;
};

/** 左栏的「删除选中的」「全部删除」「撤销」和按小组清空「最近删除」，走真实的群服务命令。 */

interface SessionLike {
  readonly id: string;
  readonly groupId: string;
  readonly deletedAt?: number;
}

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
  return { ctx, emitted };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

async function scene() {
  const { ctx, emitted } = harness();
  await groupsServer.default(ctx, {});
  const run = async (payload: Record<string, unknown>) => {
    ctx.emit('groups/command', payload);
    await settle();
  };
  await run({ op: 'createGroup', id: 'g-a', name: '甲', members: ['claude'] });
  await run({ op: 'createGroup', id: 'g-b', name: '乙', members: ['claude'] });
  for (const id of ['a1', 'a2', 'a3']) await run({ op: 'createSession', id, groupId: 'g-a' });
  for (const id of ['b1', 'b2']) await run({ op: 'createSession', id, groupId: 'g-b' });
  const sessions = (): SessionLike[] => {
    const states = emitted.filter((event) => event.type === 'groups/state');
    const state = states.at(-1)?.payload['state'] as { sessions: SessionLike[] } | undefined;
    return state?.sessions ?? [];
  };
  const trashed = (groupId?: string) =>
    sessions()
      .filter(
        (s) => typeof s.deletedAt === 'number' && (groupId === undefined || s.groupId === groupId),
      )
      .map((s) => s.id)
      .sort();
  return { run, sessions, trashed };
}

describe('批量删除对话', () => {
  it('删除选中的：只删勾的那几条，整批撤销又都回来', async () => {
    const { run, trashed } = await scene();
    await run({ op: 'trashSessions', sessionIds: ['a1', 'a3', 'a1', ''] });
    expect(trashed()).toEqual(['a1', 'a3']);
    await run({ op: 'untrashSessions', sessionIds: ['a1', 'a3'] });
    expect(trashed()).toEqual([]);
  });

  it('全部删除：只删这个小组的全部对话，别的小组不动，小组本身留着', async () => {
    const { run, sessions, trashed } = await scene();
    await run({ op: 'trashGroupSessions', groupId: 'g-a' });
    expect(trashed('g-a')).toEqual(['a1', 'a2', 'a3']);
    expect(trashed('g-b')).toEqual([]);
    expect(sessions().filter((s) => s.groupId === 'g-a')).toHaveLength(3);
  });

  it('清空最近删除带小组：只彻底删这个小组的，别的小组的「最近删除」还在', async () => {
    const { run, sessions, trashed } = await scene();
    await run({ op: 'trashSessions', sessionIds: ['a1', 'b1'] });
    await run({ op: 'emptyTrash', groupId: 'g-a' });
    expect(sessions().some((s) => s.id === 'a1')).toBe(false);
    expect(trashed('g-b')).toEqual(['b1']);
    // 不带小组照旧清全部。
    await run({ op: 'emptyTrash' });
    expect(sessions().some((s) => s.id === 'b1')).toBe(false);
  });
});
