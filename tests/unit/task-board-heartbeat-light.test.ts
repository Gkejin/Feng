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
  /** 看门狗挂过几次 setTimeout：到期时刻没变就不该再挂。 */
  timeouts: () => number;
}

const { default: applyServer } = (await import(
  new URL('../../plugins/task-board/server/index.mjs', import.meta.url).href
)) as { default: (ctx: unknown, resources: unknown) => unknown };

const { createReportStatsCache } = (await import(
  new URL('../../plugins/task-board/report.mjs', import.meta.url).href
)) as {
  createReportStatsCache: () => {
    get(center: { tasks?: Record<string, unknown>[] }, revision: number): unknown;
  };
};

const { nextWatchDeadline, watchActive } = (await import(
  new URL('../../plugins/task-board/center.mjs', import.meta.url).href
)) as {
  nextWatchDeadline: (center: { tasks: unknown }, now: number) => number | null;
  watchActive: (task: Record<string, unknown>) => boolean;
};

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
  let timeouts = 0;
  const resources = {
    timer: {
      setInterval: () => {
        const timer = { dispose: () => undefined };
        timers.push(timer);
        return timer;
      },
      setTimeout: () => {
        timeouts += 1;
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
    timeouts: () => timeouts,
  };
}

function lookupCommand(requestId: string) {
  return {
    op: 'center',
    action: 'lookup',
    requestId,
    actor: { role: 'user' },
    input: {},
  };
}

/** 已结束的件：通过、作废各一件，只用来数 finishedTotal。 */
function finishedTask(id: string, status: string, finishedAt: number) {
  return { id, title: `任务 ${id}`, status, updatedAt: finishedAt, finishedAt, order: 2 };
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

describe('状态广播轻量化与看门狗只盯活跃件', () => {
  it('库没变时连发几条只读命令，看门狗到期时刻没变就不重挂定时器', () => {
    const h = setupServer([claimedTask()]);
    h.command(lookupCommand('r-look-1'));
    const armed = h.timeouts();
    expect(armed).toBeGreaterThan(0);
    h.command(lookupCommand('r-look-2'));
    h.command(lookupCommand('r-look-3'));

    expect(h.timeouts()).toBe(armed);
  });

  it('finishedTotal 直接数已结束的件，数目和翻页口径一致', () => {
    const h = setupServer([
      claimedTask(),
      finishedTask('t-done', 'accepted', NOW - 1_000),
      finishedTask('t-void', 'cancelled', NOW - 2_000),
    ]);
    h.command(lookupCommand('r-total'));

    const receipt = h.states.at(-1)!.state.center.results!['r-total']!;
    expect(receipt['finishedTotal']).toBe(2);
  });

  it('统计按库版本缓存：同一版本不重算，版本变了或给不出版本就重算', () => {
    const cache = createReportStatsCache();
    const center = { tasks: [finishedTask('t-done', 'accepted', NOW)] };
    const first = cache.get(center, 3);

    expect(cache.get(center, 3)).toBe(first);
    expect(cache.get(center, 4)).not.toBe(first);
    const unknown = cache.get(center, -1);
    expect(cache.get(center, -1)).not.toBe(unknown);
  });

  it('nextWatchDeadline 只判活跃件：排队和已结束的件连 claim 都不读', () => {
    const touched: string[] = [];
    const watched = (task: Record<string, unknown>) =>
      new Proxy(task, {
        get(target, key, receiver) {
          if (key !== 'status' && key !== 'merge')
            touched.push(`${String(target['id'])}.${String(key)}`);
          return Reflect.get(target, key, receiver) as unknown;
        },
      });
    const tasks = new Map<string, Record<string, unknown>>([
      ['t-open', watched({ id: 't-open', status: 'open' })],
      ['t-done', watched({ id: 't-done', status: 'accepted' })],
      ['t-void', watched({ id: 't-void', status: 'cancelled' })],
    ]);

    expect(nextWatchDeadline({ tasks }, NOW)).toBeNull();
    expect(touched).toEqual([]);
  });

  it('活跃件的口径：在做、待验收、合并卡住算，其余不算', () => {
    expect(watchActive({ status: 'claimed' })).toBe(true);
    expect(watchActive({ status: 'submitted' })).toBe(true);
    expect(watchActive({ status: 'accepted', merge: { status: 'blocked' } })).toBe(true);
    expect(watchActive({ status: 'accepted' })).toBe(false);
    expect(watchActive({ status: 'open' })).toBe(false);
    expect(watchActive({ status: 'cancelled' })).toBe(false);
  });

  it('进行中的件照旧算出到期时刻，界面看到的结果不变', () => {
    const tasks = new Map([['t-heart', claimedTask()]]);
    const deadline = nextWatchDeadline({ tasks }, NOW);

    expect(deadline).not.toBeNull();
    expect(deadline).toBeLessThanOrEqual(NOW + 60_000);
  });
});
