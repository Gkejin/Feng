import { describe, expect, it, vi } from 'vitest';

const NOW = 1_700_000_000_000;

type Handler = (payload: Record<string, unknown>) => void;
interface EmittedState {
  state: {
    center: {
      lastResult: Record<string, unknown>;
      results?: Record<string, Record<string, unknown>>;
      tasks: Record<string, unknown>[];
    };
  };
}
interface Harness {
  command(payload: Record<string, unknown>): void;
  states: EmittedState[];
  notices: Record<string, unknown>[];
  writes: string[];
}

const { default: applyServer } = (await import(
  new URL('../../plugins/task-board/server/index.mjs', import.meta.url).href
)) as { default: (ctx: unknown, resources: unknown) => unknown };

/** 造一件进行中的任务：心跳要用同成员同会话续租，状态字段照真 StatePayload 给全。 */
function claimedTask(claim: Record<string, unknown> = {}) {
  return {
    id: 't-heart',
    title: '任务 t-heart',
    status: 'claimed',
    claim: {
      memberId: 'feng',
      sessionId: 's1',
      leaseUntil: NOW + 60_000,
      heartbeatAt: NOW,
      ...claim,
    },
    updatedAt: NOW,
    order: 1,
  };
}

function setupServer(tasks: Record<string, unknown>[]): Harness {
  const states: EmittedState[] = [];
  const notices: Record<string, unknown>[] = [];
  const writes: string[] = [];
  let handler: Handler = () => undefined;
  const ctx = {
    on(event: string, listener: Handler) {
      if (event === 'task-board/command') handler = listener;
      return () => undefined;
    },
    emit(event: string, payload: unknown) {
      if (event === 'task-board/state') states.push(payload as EmittedState);
      if (event === 'dispatch/notice') notices.push(payload as Record<string, unknown>);
    },
    effect(fn: () => void) {
      fn();
    },
    fs: () => ({
      mkdir: vi.fn(),
      realpath: () => Promise.resolve('/tmp/feng-diary'),
      exists: () => Promise.resolve(false),
      readText: () => Promise.resolve(''),
      writeTextAtomic: (path: string) => {
        writes.push(path);
        return Promise.resolve();
      },
    }),
    'settings:service': {
      all: () => ({
        values: { 'taskCenter.autoDiary': true, 'taskCenter.diaryDirectory': '/tmp/feng-diary' },
      }),
    },
    'task-center:store': {
      load: () => ({ meta: null, tasks, skipped: [] }),
      recentEvents: () => [],
      save: () => undefined,
    },
  };
  const timers: Record<string, unknown>[] = [];
  const resources = {
    timer: {
      setInterval: () => {
        const timer = { dispose: () => undefined };
        timers.push(timer);
        return timer;
      },
      setTimeout: () => {
        const timer = { dispose: () => undefined };
        timers.push(timer);
        return timer;
      },
    },
  };
  void applyServer(ctx, resources);
  return {
    command: (payload) => handler(payload),
    states,
    notices,
    writes,
  };
}

function heartbeatCommand(requestId = 'r-beat', ack?: number) {
  return {
    op: 'center',
    action: 'heartbeat',
    requestId,
    actor: { role: 'dispatcher', memberId: 'dispatcher' },
    session: 's1',
    input: {
      taskId: 't-heart',
      doing: '正在做什么',
      ...(ack === undefined ? {} : { ackCommandSeq: ack }),
    },
  };
}

describe('任务中心心跳轻量化', () => {
  it('一次心跳只广播一次状态，doing 随任务照常更新', () => {
    const h = setupServer([claimedTask()]);
    const before = h.states.length;
    h.command(heartbeatCommand());

    expect(h.states.length - before).toBe(1);
    const state = h.states.at(-1)!.state;
    expect(state.center.tasks.at(-1)).toMatchObject({
      id: 't-heart',
      status: 'claimed',
      claim: { doing: '正在做什么' },
    });
  });

  it('心跳不排队写日记：开启自动日记后没有写盘，也没有写失败的告警', async () => {
    const h = setupServer([claimedTask()]);
    h.command(heartbeatCommand());
    // 日记队列若有排队，会在当前微任务尾巴上落盘；等过这一拍再断言。
    await new Promise((resolve) => setTimeout(resolve, 10));

    expect(h.writes).toEqual([]);
    expect(
      h.notices.filter((notice) => {
        const message = notice['message'];
        return typeof message === 'string' && message.includes('日记');
      }),
    ).toEqual([]);
  });

  it('心跳回执只留任务编号、状态和 claim.watchAlert，并透传上级 watchCommand', () => {
    const watchCommand = { seq: 7, action: 'stop_command', guidance: '换个做法' };
    const h = setupServer([
      claimedTask({
        watchCommand,
        watchAlert: { kind: 'hung', reason: 'heartbeat_90s', detail: '90 秒没动静' },
      }),
    ]);
    h.command(heartbeatCommand('r-command', 6));

    const receipt = h.states.at(-1)!.state.center.results!['r-command']!;
    expect(receipt).toMatchObject({
      requestId: 'r-command',
      action: 'heartbeat',
      ok: true,
      error: '',
      watchCommand,
      task: {
        id: 't-heart',
        status: 'claimed',
        claim: {
          watchAlert: { kind: 'hung', reason: 'heartbeat_90s' },
        },
      },
    });
    const slimTask = receipt['task'] as Record<string, unknown>;
    expect(Object.keys(slimTask).sort()).toEqual(['claim', 'id', 'status']);
    expect(Object.keys(slimTask['claim'] as Record<string, unknown>)).toEqual(['watchAlert']);
    expect('card' in receipt).toBe(false);
    expect('returned' in receipt).toBe(false);
    expect('empty' in receipt).toBe(false);
  });
});
