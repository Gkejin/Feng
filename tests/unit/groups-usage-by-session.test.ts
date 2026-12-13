import { describe, expect, it } from 'vitest';
import { SESSION_ENV_EVENT } from '@feng/contracts';
import apply from '../../plugins/groups/server/index.mjs';

const { createGroupState, recordSessionEnv, recordUsage, usageView, viewState } =
  await import('../../plugins/groups/state.mjs');

type GroupsEventListener = (payload: Record<string, unknown>) => void;

interface GroupsServerHarness {
  readonly ctx: Record<string, unknown>;
  readonly emit: (event: string, payload: Record<string, unknown>) => void;
  readonly latest: () => Record<string, unknown>;
  readonly stop: () => void;
}

function createHarness(): GroupsServerHarness {
  const listeners = new Map<string, Set<GroupsEventListener>>();
  const states: Record<string, unknown>[] = [];
  const cleanups: (() => void)[] = [];
  const ctx = {
    on(event: string, listener: GroupsEventListener) {
      const current = listeners.get(event) ?? new Set<GroupsEventListener>();
      current.add(listener);
      listeners.set(event, current);
      return () => {
        current.delete(listener);
      };
    },
    emit(event: string, payload: Record<string, unknown>) {
      if (event === 'groups/state' && payload['state'] !== undefined) {
        states.push(payload['state'] as Record<string, unknown>);
      }
      for (const listener of [...(listeners.get(event) ?? [])]) {
        listener(payload);
      }
    },
    effect(run: () => (() => void) | void) {
      const cleanup = run();
      if (typeof cleanup === 'function') cleanups.push(cleanup);
    },
  };
  return {
    ctx,
    emit: (event, payload) => {
      for (const listener of [...(listeners.get(event) ?? [])]) {
        listener(payload);
      }
    },
    latest: () => {
      const last = states.at(-1);
      if (last === undefined) throw new Error('还没有下发过群状态');
      return last;
    },
    stop: () => {
      for (const cleanup of cleanups) cleanup();
    },
  };
}

describe('群用量按对话各记一份', () => {
  it('同一成员在两段对话各报一次，两份都留、按成员汇总照旧', () => {
    const state = createGroupState(1000);
    recordUsage(state, {
      day: '2026-12-08',
      memberId: 'fake-a',
      sessionId: 's-1',
      used: 100,
      size: 1000,
      cost: 0.1,
      currency: 'USD',
    });
    recordUsage(state, {
      day: '2026-12-08',
      memberId: 'fake-a',
      sessionId: 's-2',
      used: 200,
      size: 2000,
      cost: 0.2,
      currency: 'USD',
    });

    expect(state.usage.map((row) => row['sessionId'])).toEqual(['s-1', 's-2']);
    const usage = usageView(state);
    expect(usage['bySession']).toEqual({
      'fake-a': {
        's-1': {
          used: 100,
          size: 1000,
          cost: 0.1,
          currency: 'USD',
          estimated: false,
          tokenReported: true,
          day: '2026-12-08',
        },
        's-2': {
          used: 200,
          size: 2000,
          cost: 0.2,
          currency: 'USD',
          estimated: false,
          tokenReported: true,
          day: '2026-12-08',
        },
      },
    });
    // 状态栏读的按成员汇总照旧：后报的那一段仍是这个成员的数（单会话时就是它自己的数）。
    expect(usage['byMember']).toMatchObject({ 'fake-a': { used: 200, size: 2000 } });
  });

  it('同一段对话再报一次只换这一段，不新增一份', () => {
    const state = createGroupState(1000);
    recordUsage(state, { memberId: 'fake-a', sessionId: 's-1', used: 100, size: 1000 });
    recordUsage(state, { memberId: 'fake-a', sessionId: 's-2', used: 200, size: 2000 });
    recordUsage(state, { memberId: 'fake-a', sessionId: 's-1', used: 150, size: 1500 });

    expect(state.usage).toHaveLength(2);
    const bySession = usageView(state)['bySession'] as Record<
      string,
      Record<string, Record<string, unknown>>
    >;
    expect(bySession['fake-a']?.['s-1']?.['used']).toBe(150);
    expect(bySession['fake-a']?.['s-2']?.['used']).toBe(200);
  });

  it('同一成员在两段对话各收一次环境，按会话两份、成员最新一份给状态栏', () => {
    const state = createGroupState(1000);
    recordSessionEnv(state, {
      sessionId: 's-1',
      memberId: 'm-1',
      cwd: '/a',
      model: 'opus',
      permissionMode: 'ask',
      at: 1,
    });
    recordSessionEnv(state, {
      sessionId: 's-2',
      memberId: 'm-1',
      cwd: '/b',
      model: 'haiku',
      permissionMode: 'auto',
      at: 2,
    });

    expect(state.envBySession).toEqual({
      'm-1': {
        's-1': { sessionId: 's-1', cwd: '/a', model: 'opus', permissionMode: 'ask', at: 1 },
        's-2': { sessionId: 's-2', cwd: '/b', model: 'haiku', permissionMode: 'auto', at: 2 },
      },
    });
    expect(state.env?.['m-1']).toEqual({
      sessionId: 's-2',
      cwd: '/b',
      model: 'haiku',
      permissionMode: 'auto',
      at: 2,
    });
  });

  it('下发带按会话的用量和环境，原来的字段还在', () => {
    const state = createGroupState(1000);
    recordUsage(state, { memberId: 'fake-a', sessionId: 's-1', used: 100, size: 1000 });
    recordUsage(state, { memberId: 'fake-a', sessionId: 's-2', used: 200, size: 2000 });
    recordSessionEnv(state, { sessionId: 's-1', memberId: 'm-1', cwd: '/a', at: 1 });
    recordSessionEnv(state, { sessionId: 's-2', memberId: 'm-1', cwd: '/b', at: 2 });

    const view = viewState(state);
    const usage = view['usage'] as Record<string, unknown>;
    expect(usage['byMember']).toMatchObject({ 'fake-a': { used: 200 } });
    expect(Object.keys(usage['bySession'] as Record<string, unknown>)).toEqual(['fake-a']);
    expect(view['env']).toMatchObject({ 'm-1': { cwd: '/b' } });
    expect(view['envBySession']).toMatchObject({
      'm-1': { 's-1': { cwd: '/a' }, 's-2': { cwd: '/b' } },
    });
  });
});

describe('群后端把用量和环境的对话号传下去', () => {
  it('两段对话各来一次 usage/updated，群状态两份都在', async () => {
    const harness = createHarness();
    await apply(harness.ctx, {});
    try {
      harness.emit('usage/updated', {
        type: 'usage/updated',
        memberId: 'fake-a',
        sessionId: 's-1',
        day: '2026-12-08',
        used: 100,
        size: 1000,
      });
      harness.emit('usage/updated', {
        type: 'usage/updated',
        memberId: 'fake-a',
        sessionId: 's-2',
        day: '2026-12-08',
        used: 200,
        size: 2000,
      });
      const state = harness.latest();
      const usage = state['usage'] as Record<string, unknown>;
      expect(usage['byMember']).toMatchObject({ 'fake-a': { used: 200, size: 2000 } });
      expect(usage['bySession']).toMatchObject({
        'fake-a': {
          's-1': { used: 100, size: 1000 },
          's-2': { used: 200, size: 2000 },
        },
      });
    } finally {
      harness.stop();
    }
  });

  it('两段对话各来一次 session/env，群状态两份都在', async () => {
    const harness = createHarness();
    await apply(harness.ctx, {});
    try {
      harness.emit(SESSION_ENV_EVENT, {
        sessionId: 's-1',
        memberId: 'm-1',
        cwd: '/a',
        model: 'opus',
        permissionMode: 'ask',
        at: 1,
      });
      harness.emit(SESSION_ENV_EVENT, {
        sessionId: 's-2',
        memberId: 'm-1',
        cwd: '/b',
        model: 'haiku',
        permissionMode: 'auto',
        at: 2,
      });
      const state = harness.latest();
      expect(state['env']).toMatchObject({ 'm-1': { cwd: '/b', model: 'haiku' } });
      expect(state['envBySession']).toMatchObject({
        'm-1': {
          's-1': { cwd: '/a', model: 'opus' },
          's-2': { cwd: '/b', model: 'haiku' },
        },
      });
    } finally {
      harness.stop();
    }
  });
});
