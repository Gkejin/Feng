// 覆盖：任务中心右栏逐成员名额（task-board 的 emitState 走派活插件的只读服务）
import { describe, expect, it } from 'vitest';

type Handler = (payload: Record<string, unknown>) => void;

interface Member {
  id: string;
  limit: number;
  running: number;
  reason: string;
}
interface CapacityService {
  memberCapacity: () => unknown;
}
interface CapacitySnapshot {
  memberCapacity: () => Member[];
}
interface EmittedState {
  state: { members: Member[] };
}

const taskBoardUrl = new URL('../../plugins/task-board/server/index.mjs', import.meta.url).href;
const { default: applyTaskBoard } = (await import(taskBoardUrl)) as {
  default: (ctx: unknown, resources: unknown) => unknown;
};
const dispatchUrl = new URL('../../plugins/dispatch/server/index.mjs', import.meta.url).href;
const { default: applyDispatch } = (await import(dispatchUrl)) as {
  default: (ctx: unknown, resources: unknown) => Promise<unknown>;
};

/** 起任务中心插件：ctx.reflect 给出（或给不出）派活服务，收集它发出去的 task-board/state。 */
function taskBoardHarness(dispatchService: CapacityService | null): EmittedState[] {
  const states: EmittedState[] = [];
  const ctx: Record<string, unknown> = {
    on() {
      return () => undefined;
    },
    emit(event: string, payload: Record<string, unknown>) {
      if (event === 'task-board/state') states.push(payload as unknown as EmittedState);
    },
    effect(fn: () => (() => void) | void) {
      fn();
    },
    fs: () => undefined,
    'settings:service': { all: () => ({ values: {} }) },
    'task-center:store': {
      load: () => ({ meta: null, tasks: [], skipped: [] }),
      recentEvents: () => [],
      save: () => undefined,
    },
    reflect: {
      get(name: string) {
        return name === 'dispatch:service' ? (dispatchService ?? undefined) : undefined;
      },
    },
  };
  applyTaskBoard(ctx, {
    timer: {
      setInterval: () => ({ dispose: () => undefined }),
      setTimeout: () => ({ dispose: () => undefined }),
    },
  });
  return states;
}

function membersOf(states: EmittedState[]): Member[] {
  return states.at(-1)!.state.members;
}

describe('任务中心状态带逐成员名额', () => {
  it('取得派活服务时 members 来自 memberCapacity', () => {
    const members: Member[] = [
      { id: 'feng', limit: 8, running: 3, reason: '' },
      { id: 'marvis', limit: 2, running: 2, reason: 'quota' },
      { id: 'antigravity', limit: 1, running: 0, reason: 'rest' },
    ];
    const states = taskBoardHarness({ memberCapacity: () => members });
    expect(membersOf(states)).toEqual(members);
  });

  it('额度用完的成员 reason 是 quota', () => {
    const states = taskBoardHarness({
      memberCapacity: () => [{ id: 'marvis', limit: 2, running: 0, reason: 'quota' }],
    });
    expect(membersOf(states)).toEqual([{ id: 'marvis', limit: 2, running: 0, reason: 'quota' }]);
  });

  it('没装派活插件时 members 是空数组', () => {
    const states = taskBoardHarness(null);
    expect(membersOf(states)).toEqual([]);
  });

  it('派活服务现算上限与额度用完原因', async () => {
    const listeners = new Map<string, Handler[]>();
    const provided: unknown[] = [];
    const ctx: Record<string, unknown> = {
      emit(event: string, payload: Record<string, unknown>) {
        for (const handler of [...(listeners.get(event) ?? [])]) handler(payload);
      },
      on(event: string, handler: Handler) {
        listeners.set(event, [...(listeners.get(event) ?? []), handler]);
        return () => undefined;
      },
      effect(fn: () => (() => void) | void) {
        fn();
        return () => undefined;
      },
      'settings:service': { all: () => ({ values: {} }) },
    };
    await applyDispatch(ctx, {
      dataDir: '/data/dispatch',
      pluginDir: '/plugins/dispatch',
      timer: {
        setInterval: () => ({ dispose: () => undefined }),
        setTimeout: () => ({ dispose: () => undefined }),
        clearTimeout: () => undefined,
        clearInterval: () => undefined,
      },
      provide(name: string, service: unknown) {
        expect(name).toBe('service');
        provided.push(service);
        return () => undefined;
      },
    });
    const service = provided[0] as CapacitySnapshot;

    // 外壳交来名额：feng 上限 8。
    for (const handler of listeners.get('dispatch/command') ?? []) {
      handler({
        op: 'memberQuota',
        quota: { members: { feng: { limit: 8, rest: null } }, duty: { feng: true } },
      });
    }
    const fresh = service.memberCapacity();
    expect(fresh.find((item) => item.id === 'feng')).toMatchObject({
      id: 'feng',
      limit: 8,
      running: 0,
      reason: '',
    });

    // 健康报告说 feng 额度有问题：空着原因变成 quota。
    for (const handler of listeners.get('health/report') ?? []) {
      handler({
        report: { rows: [{ id: 'feng', checks: [{ name: 'quota', status: '有问题' }] }] },
      });
    }
    expect(service.memberCapacity().find((item) => item.id === 'feng')?.reason).toBe('quota');
  });
});
