import { describe, expect, it } from 'vitest';
import { SESSION_ENV_EVENT } from '@feng/contracts';
import apply from '../server/index.mjs';

type Handler = (payload: unknown) => void;

interface Harness {
  readonly ctx: Record<string, unknown>;
  readonly handlers: Map<string, Handler>;
  readonly states: Record<string, unknown>[];
  readonly stop: () => void;
}

function createHarness(): Harness {
  const handlers = new Map<string, Handler>();
  const states: Record<string, unknown>[] = [];
  const cleanups: (() => void)[] = [];
  const ctx = {
    on(event: string, handler: Handler) {
      handlers.set(event, handler);
      return () => {
        handlers.delete(event);
      };
    },
    emit(type: string, payload: Record<string, unknown>) {
      if (type === 'groups/state' && payload['state'] !== undefined) {
        states.push(payload['state'] as Record<string, unknown>);
      }
    },
    effect(run: () => (() => void) | void) {
      const cleanup = run();
      if (typeof cleanup === 'function') cleanups.push(cleanup);
    },
  };
  return {
    ctx,
    handlers,
    states,
    stop: () => {
      for (const cleanup of cleanups) cleanup();
    },
  };
}

async function startedHarness(): Promise<Harness> {
  const harness = createHarness();
  await apply(harness.ctx, {});
  expect(harness.handlers.get(SESSION_ENV_EVENT)).toBeDefined();
  return harness;
}

function emitEnv(harness: Harness, payload: Record<string, unknown>): void {
  harness.handlers.get(SESSION_ENV_EVENT)?.(payload);
}

function latestEnv(harness: Harness): Record<string, unknown> {
  const last = harness.states.at(-1);
  expect(last).toBeDefined();
  return (last?.['env'] ?? {}) as Record<string, unknown>;
}

describe('群后端转发会话环境到 groups/state', () => {
  it('发一条 session/env 后 env[memberId] 带那四项', async () => {
    const harness = await startedHarness();
    try {
      emitEnv(harness, {
        sessionId: 's-1',
        memberId: 'm-1',
        cwd: '/work',
        model: 'opus',
        permissionMode: 'ask',
        at: 1700000000000,
      });
      expect(latestEnv(harness)['m-1']).toEqual({
        sessionId: 's-1',
        cwd: '/work',
        model: 'opus',
        permissionMode: 'ask',
        at: 1700000000000,
      });
    } finally {
      harness.stop();
    }
  });

  it('同一成员再发一条覆盖先到的，别的成员不受影响', async () => {
    const harness = await startedHarness();
    try {
      emitEnv(harness, {
        sessionId: 's-1',
        memberId: 'm-1',
        cwd: '/a',
        model: 'opus',
        permissionMode: 'ask',
        at: 1,
      });
      emitEnv(harness, {
        sessionId: 's-2',
        memberId: 'm-2',
        cwd: '/b',
        model: 'haiku',
        permissionMode: 'auto',
        at: 2,
      });
      emitEnv(harness, {
        sessionId: 's-3',
        memberId: 'm-1',
        cwd: '/c',
        model: 'sonnet',
        permissionMode: 'plan',
        at: 3,
      });
      const env = latestEnv(harness);
      expect(env['m-1']).toEqual({
        sessionId: 's-3',
        cwd: '/c',
        model: 'sonnet',
        permissionMode: 'plan',
        at: 3,
      });
      expect(env['m-2']).toEqual({
        sessionId: 's-2',
        cwd: '/b',
        model: 'haiku',
        permissionMode: 'auto',
        at: 2,
      });
    } finally {
      harness.stop();
    }
  });

  it('停用后再发不再更新', async () => {
    const harness = await startedHarness();
    emitEnv(harness, {
      sessionId: 's-1',
      memberId: 'm-1',
      cwd: '/a',
      model: 'opus',
      permissionMode: 'ask',
      at: 1,
    });
    expect(latestEnv(harness)['m-1']).toEqual({
      sessionId: 's-1',
      cwd: '/a',
      model: 'opus',
      permissionMode: 'ask',
      at: 1,
    });
    harness.stop();
    const count = harness.states.length;
    emitEnv(harness, {
      sessionId: 's-9',
      memberId: 'm-1',
      cwd: '/z',
      model: 'haiku',
      permissionMode: 'auto',
      at: 9,
    });
    expect(harness.states).toHaveLength(count);
    expect(latestEnv(harness)['m-1']).toEqual({
      sessionId: 's-1',
      cwd: '/a',
      model: 'opus',
      permissionMode: 'ask',
      at: 1,
    });
  });
});
