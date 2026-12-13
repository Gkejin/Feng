import { describe, expect, it } from 'vitest';

const modulePath = String('../../plugins/session-cleanup/server/index.mjs');
const {
  SESSION_CLEANUP_COMMAND_EVENT,
  SESSION_CLEANUP_STATE_EVENT,
  default: applySessionCleanup,
} = (await import(modulePath)) as unknown as {
  SESSION_CLEANUP_COMMAND_EVENT: string;
  SESSION_CLEANUP_STATE_EVENT: string;
  default: (ctx: unknown, resources: unknown, deps: { executor: unknown }) => Promise<void> | void;
};

interface Call {
  args: string[];
}
interface Harness {
  calls: Call[];
  states: Record<string, unknown>[];
  dispatch(payload: Record<string, unknown>): Promise<Record<string, unknown>>;
  unload(): void;
}
const SCRIPT = 'D:/临时/清理辅助蜂群会话.cjs';
const DATA_DIR = 'D:/临时/风数据/session-cleanup';

function line(id: string, cli: string): string {
  return JSON.stringify({
    家名: cli,
    会话编号: id,
    状态: '可清理',
    动作: 'delete',
    原因: '',
    路径: ['C:/临时/' + id + '.jsonl'],
  });
}
const PLAN = [
  line('f-1', '风'),
  line('a-1', 'antigravity'),
  line('m-1', 'marvis'),
  JSON.stringify({
    家名: 'claude',
    会话编号: 'c-1',
    状态: '用户自己删',
    动作: 'skip',
    原因: 'Claude 的会话由用户自己删',
    路径: [],
  }),
].join('\n');

function makeHarness(
  services: Record<string, unknown>,
  stdoutFor?: (args: readonly string[]) => string,
): Harness {
  const listeners = new Map<string, Set<(p: Record<string, unknown>) => unknown>>();
  const stops: (() => void)[] = [];
  const states: Record<string, unknown>[] = [];
  const calls: Call[] = [];
  const ctx: Record<string, unknown> = {
    fs: () => ({
      exists: () => Promise.resolve(false),
      readText: () => Promise.resolve(JSON.stringify({ script: SCRIPT })),
    }),
    on(event: string, listener: (p: Record<string, unknown>) => unknown) {
      const set = listeners.get(event) ?? new Set();
      set.add(listener);
      listeners.set(event, set);
      return () => {
        set.delete(listener);
      };
    },
    emit(event: string, payload: Record<string, unknown>) {
      if (event === SESSION_CLEANUP_STATE_EVENT) states.push(payload);
    },
    effect(cb: () => (() => void) | void) {
      const stop = cb();
      if (typeof stop === 'function') stops.push(stop);
      return () => undefined;
    },
    ...services,
  };
  const executor = (_program: string, args: readonly string[]) => {
    calls.push({ args: [...args] });
    return Promise.resolve({
      stdout: stdoutFor ? stdoutFor(args) : args.includes('--plan') ? PLAN : '',
      stderr: '',
      exitCode: 0,
      timedOut: false,
    });
  };
  void applySessionCleanup(ctx, { dataDir: DATA_DIR }, { executor });
  return {
    calls,
    states,
    async dispatch(payload) {
      await Promise.all(
        [...(listeners.get(SESSION_CLEANUP_COMMAND_EVENT) ?? [])].map((l) => l(payload)),
      );
      const last = states.at(-1);
      if (last === undefined) throw new Error('没有发出 session-cleanup/state');
      return last;
    },
    unload() {
      for (const stop of stops.reverse()) stop();
    },
  };
}

describe('辅助蜂群会话清理：真删按成员调 deleteSessions', () => {
  it('三家各收到自己的会话号，按各自口径传参；删成的用 --forget 划掉；Claude 一条不碰', async () => {
    const got: Record<string, unknown[]> = {};
    const harness = makeHarness({
      'member-feng:service': {
        deleteSessions: (items: unknown[]) => {
          got['feng'] = items;
          return Promise.resolve([{ id: 'f-1', ok: true, error: '' }]);
        },
      },
      'member-antigravity:service': {
        deleteSessions: (items: unknown[]) => {
          got['agy'] = items;
          return Promise.resolve([{ id: 'a-1', ok: true, error: '' }]);
        },
      },
      'member-marvis:service': {
        deleteSessions: (items: unknown[]) => {
          got['marvis'] = items;
          return Promise.resolve([{ id: 'm-1', ok: true, error: '' }]);
        },
      },
    });
    const state = await harness.dispatch({ op: 'cleanAll', confirm: true });
    expect(got).toEqual({
      feng: [{ sessionId: 'f-1' }],
      agy: [{ id: 'a-1' }],
      marvis: [{ conversationId: 'm-1' }],
    });
    expect(state['message']).toBe('已清理 3 个会话');
    expect(state['deleted']).toHaveLength(3);
    expect(
      (state['sessions'] as Record<string, unknown>[]).find((r) => r['id'] === 'c-1'),
    ).toMatchObject({ action: 'skip', reason: 'Claude 的会话由用户自己删' });
    expect(harness.calls.map((c) => c.args)).toEqual([
      [SCRIPT, '--plan', '--json'],
      [SCRIPT, '--forget', 'f-1', 'a-1', 'm-1'],
    ]);
    harness.unload();
  });

  it('一家插件关着整批留下写原因，别家照删', async () => {
    const agyCalls: unknown[][] = [];
    const harness = makeHarness({
      'member-feng:service': {
        deleteSessions: () => Promise.resolve([{ id: 'f-1', ok: true, error: '' }]),
      },
    });
    const state = await harness.dispatch({ op: 'cleanAll', confirm: true });
    expect(agyCalls).toEqual([]);
    expect(state['message']).toBe('已清理 1 个会话');
    const sessions = state['sessions'] as Record<string, unknown>[];
    expect(sessions.find((r) => r['id'] === 'a-1')).toMatchObject({
      action: 'skip',
      reason: 'Antigravity插件关着，删不了',
    });
    expect(sessions.find((r) => r['id'] === 'm-1')).toMatchObject({
      action: 'skip',
      reason: 'Marvis插件关着，删不了',
    });
    expect(harness.calls.map((c) => c.args)).toEqual([
      [SCRIPT, '--plan', '--json'],
      [SCRIPT, '--forget', 'f-1'],
    ]);
    harness.unload();
  });

  it('成员回失败的不划掉、原因照写进留下的条目', async () => {
    let seen: unknown[] = [];
    const harness = makeHarness({
      'member-feng:service': {
        deleteSessions: (items: unknown[]) => {
          seen = items;
          return Promise.resolve([{ id: 'f-1', ok: false, error: '文件被占用，删不了' }]);
        },
      },
      'member-antigravity:service': {
        deleteSessions: () => Promise.resolve([{ id: 'a-1', ok: true, error: '' }]),
      },
      'member-marvis:service': {
        deleteSessions: () => Promise.resolve([{ id: 'm-1', ok: true, error: '' }]),
      },
    });
    const state = await harness.dispatch({ op: 'cleanAll', confirm: true });
    expect(seen).toEqual([{ sessionId: 'f-1' }]);
    expect(state['message']).toBe('已清理 2 个会话');
    const sessions = state['sessions'] as Record<string, unknown>[];
    expect(sessions.find((r) => r['id'] === 'f-1')).toMatchObject({
      action: 'skip',
      reason: '文件被占用，删不了',
    });
    expect(harness.calls.map((c) => c.args)).toEqual([
      [SCRIPT, '--plan', '--json'],
      [SCRIPT, '--forget', 'a-1', 'm-1'],
    ]);
    harness.unload();
  });
});
