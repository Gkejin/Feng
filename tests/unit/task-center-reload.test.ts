import { describe, expect, it, vi } from 'vitest';
import { createCenter, publish } from '../../plugins/task-board/center.mjs';

interface StatePayload {
  type: string;
  pluginId: string;
  state: {
    center: {
      tasks: Record<string, unknown>[];
      lastResult: Record<string, unknown>;
    };
  };
}
type Handler = (payload: unknown) => void;

const serverUrl = new URL('../../plugins/task-board/server/index.mjs', import.meta.url).href;
const { default: apply } = (await import(serverUrl)) as {
  default: (ctx: unknown, resources: unknown) => unknown;
};

const scheduler = { role: 'scheduler', memberId: 'main-brain' } as const;

interface ReloadInterval {
  ms: number;
  fire: () => void;
  disposed: boolean;
  dispose: () => void;
}

interface Harness {
  handler: Handler;
  states: StatePayload[];
  loadCount: () => number;
  writeTaskToStore: (task: Record<string, unknown>) => void;
  tick: () => void;
  reloadInterval: ReloadInterval | undefined;
  stop: () => void;
}

/** 假 ctx / resources 起插件：存档是空的可变数组，测试能绕过服务直接往库里写。 */
function setup(): Harness {
  const states: StatePayload[] = [];
  let handler: Handler = () => undefined;
  const tasks: Record<string, unknown>[] = [];
  let loads = 0;
  const intervals: ReloadInterval[] = [];
  let stopEffect: (() => void) | undefined;
  const store = {
    load() {
      loads += 1;
      return { meta: null, tasks, skipped: [] };
    },
    recentEvents: () => [],
    save: () => undefined,
  };
  const ctx = {
    on(event: string, listener: Handler) {
      if (event === 'task-board/command') handler = listener;
      return () => undefined;
    },
    emit(event: string, payload: Record<string, unknown>) {
      if (event === 'task-board/state') states.push(payload as unknown as StatePayload);
    },
    effect(fn: () => (() => void) | void) {
      stopEffect = fn() ?? undefined;
    },
    fs: vi.fn(),
    'settings:service': { all: () => ({ values: {} }) },
    'task-center:store': store,
  };
  const resources = {
    timer: {
      setInterval(callback: () => void, ms: number) {
        const interval: ReloadInterval = {
          ms,
          fire: callback,
          disposed: false,
          dispose: () => {
            interval.disposed = true;
          },
        };
        intervals.push(interval);
        return interval;
      },
      setTimeout() {
        return { dispose: () => undefined };
      },
    },
  };
  void apply(ctx, resources);
  const reloadInterval = intervals.find((interval) => interval.ms === 10_000);
  return {
    handler: (payload) => handler(payload),
    states,
    loadCount: () => loads,
    writeTaskToStore: (task) => {
      tasks.push(task);
    },
    tick: () => {
      if (reloadInterval !== undefined && !reloadInterval.disposed) reloadInterval.fire();
    },
    reloadInterval,
    stop: () => stopEffect?.(),
  };
}

describe('风命令行开工：内存里找不到任务时先重读库', () => {
  it('直写桥在后台写进库的新任务，startBySelf 找得到并开工，且只重读一次', () => {
    const h = setup();
    // 先用状态机造一件有效任务，再绕过服务直接写进库（模拟直写桥在后台写入）。
    const seed = createCenter();
    const published = publish(
      seed,
      scheduler,
      {
        title: '后台写进库的新活',
        goal: '把甲修好',
        steps: ['第一步'],
        verify: '跑测试全过',
        writeScope: ['src/a.ts'],
      },
      Date.now(),
    );
    expect(published.error).toBe('');
    const task = published.task!;
    h.writeTaskToStore(task as unknown as Record<string, unknown>);
    expect(h.states.at(-1)?.state.center.tasks.some((t) => t['id'] === task.id)).toBe(false);
    const loadsBefore = h.loadCount();

    // 发开工命令：这件不在内存里，服务要先重读库才找得到。
    h.handler({
      op: 'center',
      action: 'startBySelf',
      requestId: 'r-start',
      actor: scheduler,
      input: { taskId: task.id, who: '主助手' },
    });

    const state = h.states.at(-1)!.state;
    expect(state.center.lastResult).toMatchObject({
      requestId: 'r-start',
      action: 'startBySelf',
      ok: true,
      error: '',
    });
    expect(state.center.tasks.find((t) => t['id'] === task.id)?.['status']).toBe('claimed');
    expect(h.loadCount()).toBe(loadsBefore + 1);
  });
});

describe('任务中心外部直写后定时重读', () => {
  function publishedTask(): Record<string, unknown> {
    const seed = createCenter();
    const published = publish(
      seed,
      scheduler,
      {
        title: '直写进库的活',
        goal: '把乙修好',
        steps: ['第一步'],
        verify: '跑测试全过',
        writeScope: ['src/b.ts'],
      },
      Date.now(),
    );
    expect(published.error).toBe('');
    return published.task as unknown as Record<string, unknown>;
  }

  it('库有新任务时，10 秒定时重读把状态发出去', () => {
    const h = setup();
    expect(h.reloadInterval?.ms).toBe(10_000);
    const before = h.states.length;
    const task = publishedTask();
    h.writeTaskToStore(task);
    expect(h.states.at(-1)?.state.center.tasks.some((item) => item['id'] === task['id'])).toBe(
      false,
    );

    h.tick();

    expect(h.states.length).toBe(before + 1);
    expect(h.states.at(-1)?.state.center.tasks.some((item) => item['id'] === task['id'])).toBe(
      true,
    );
  });

  it('库没变化时定时重读不发状态', () => {
    const h = setup();
    const before = h.states.length;
    const loadsBefore = h.loadCount();

    h.tick();
    h.tick();

    expect(h.loadCount()).toBe(loadsBefore + 2);
    expect(h.states.length).toBe(before);
  });

  it('插件关掉后定时重读的定时器释放', () => {
    const h = setup();
    const interval = h.reloadInterval;
    expect(interval).toBeDefined();

    h.stop();

    expect(interval?.disposed).toBe(true);
    const statesBefore = h.states.length;
    const loadsBefore = h.loadCount();
    h.tick();
    expect(h.states.length).toBe(statesBefore);
    expect(h.loadCount()).toBe(loadsBefore);
  });
});
