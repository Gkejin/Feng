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

interface Harness {
  handler: Handler;
  states: StatePayload[];
  loadCount: () => number;
  writeTaskToStore: (task: Record<string, unknown>) => void;
}

/** 假 ctx / resources 起插件：存档是空的可变数组，测试能绕过服务直接往库里写。 */
function setup(): Harness {
  const states: StatePayload[] = [];
  let handler: Handler = () => undefined;
  const tasks: Record<string, unknown>[] = [];
  let loads = 0;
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
      fn();
    },
    fs: vi.fn(),
    'settings:service': { all: () => ({ values: {} }) },
    'task-center:store': store,
  };
  void apply(ctx, {});
  return {
    handler: (payload) => handler(payload),
    states,
    loadCount: () => loads,
    writeTaskToStore: (task) => {
      tasks.push(task);
    },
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
