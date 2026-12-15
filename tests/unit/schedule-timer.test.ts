import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ScheduleRecord, SchedulesStore } from '../../packages/contracts/src/index';

const scheduleUrl = new URL('../../plugins/schedule/server/index.mjs', import.meta.url).href;
const { default: applySchedule } = (await import(scheduleUrl)) as {
  default: (ctx: unknown, resources: unknown) => Promise<unknown>;
};

const NOTICE_EVENT = 'schedule/notice';
const STORE_SERVICE = 'dispatch:schedules-store';
const DISPATCH_SERVICE = 'dispatch:service';
const COMMAND_EVENT = 'schedule/command';

type Listener = (payload: Record<string, unknown>) => void | Promise<void>;

interface HarnessEvent {
  event: string;
  payload: Record<string, unknown>;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

interface FakeStore {
  rows: Map<string, ScheduleRecord>;
  service: SchedulesStore;
}

function makeStore(seed: readonly ScheduleRecord[] = []): FakeStore {
  const rows = new Map<string, ScheduleRecord>(
    seed.map((record) => [record.id, { ...record }] as const),
  );
  const put = (record: ScheduleRecord): void => {
    rows.set(record.id, { ...record });
  };
  return {
    rows,
    service: {
      list: () => [...rows.values()].map((record) => ({ ...record })),
      put,
      upsert: put,
      remove: (id) => rows.delete(id),
    },
  };
}

interface FakeTimerHandle {
  fn: () => void | Promise<void>;
  ms: number;
  armedAt: number;
  disposed: boolean;
}

function makeFakeTimer() {
  const intervals: FakeTimerHandle[] = [];
  // 补跑兜底和递归的调度节拍都记进 timeouts；挂起的最后一支就是当前的调度节拍。
  const timeouts: FakeTimerHandle[] = [];
  return {
    intervals,
    timeouts,
    setInterval(fn: () => void | Promise<void>, ms: number) {
      const handle: FakeTimerHandle = { fn, ms, armedAt: Date.now(), disposed: false };
      intervals.push(handle);
      return {
        dispose: () => {
          handle.disposed = true;
        },
      };
    },
    setTimeout(fn: () => void | Promise<void>, ms: number) {
      const handle: FakeTimerHandle = { fn, ms, armedAt: Date.now(), disposed: false };
      timeouts.push(handle);
      return {
        dispose: () => {
          handle.disposed = true;
        },
      };
    },
  };
}

interface DispatchState {
  count: number;
  payloads: Record<string, unknown>[];
}

interface FakeCtx extends Record<string, unknown> {
  emit(event: string, payload: Record<string, unknown>): void;
}

interface Harness {
  events: HarnessEvent[];
  ctx: FakeCtx;
  timer: ReturnType<typeof makeFakeTimer>;
  stops: (() => void)[];
  dispatch: DispatchState;
  store: FakeStore;
  setPaused(value: boolean): void;
  setDispatchResult(reason: 'busy' | 'quota' | null): void;
  tick(): Promise<void>;
  command(op: string, payload?: Record<string, unknown>): Promise<void>;
  unload(): void;
}

async function makeHarness(
  options: {
    seed?: readonly ScheduleRecord[];
    dispatchTask?: (payload: Record<string, unknown>) => Promise<void>;
    dispatchResult?: 'busy' | 'quota';
    now?: Date;
  } = {},
): Promise<Harness> {
  const { seed = [], dispatchTask, dispatchResult: initialResult, now } = options;
  const fake = makeStore(seed);
  const listeners = new Map<string, Listener[]>();
  const events: HarnessEvent[] = [];
  const stops: (() => void)[] = [];
  const dispatch: DispatchState = { count: 0, payloads: [] };

  const ctx: FakeCtx = {
    emit(event: string, payload: Record<string, unknown>) {
      events.push({ event, payload });
      for (const handler of [...(listeners.get(event) ?? [])]) {
        void handler(payload);
      }
    },
    on(event: string, handler: Listener) {
      const current = [...(listeners.get(event) ?? []), handler];
      listeners.set(event, current);
      return () => {
        listeners.set(
          event,
          current.filter((item) => item !== handler),
        );
      };
    },
    effect(run: () => (() => void) | void) {
      const stop = run();
      if (typeof stop === 'function') {
        stops.push(stop);
      }
      return stop;
    },
    'settings:service': { all: () => ({ values: {} as Record<string, unknown> }) },
  };
  ctx[STORE_SERVICE] = fake.service;

  const timer = makeFakeTimer();
  const dispatchTaskFn =
    dispatchTask ??
    ((payload: Record<string, unknown>) => {
      dispatch.count += 1;
      dispatch.payloads.push(payload);
      return Promise.resolve();
    });
  // 定时任务只经派活插件的服务派活：这里按用例给一份假的，忙、额度、暂停都由它回。
  const dispatchResult: { reason: 'busy' | 'quota' | null } = { reason: initialResult ?? null };
  const paused = { value: false };
  ctx[DISPATCH_SERVICE] = {
    paused: () => paused.value,
    async dispatchScheduled(payload: Record<string, unknown>) {
      if (dispatchResult.reason !== null) {
        return { ok: false, reason: dispatchResult.reason };
      }
      await dispatchTaskFn(payload);
      return { ok: true };
    },
  };
  const resources = {
    dataDir: '/data/schedule',
    pluginDir: '/plugins/schedule',
    timer,
  };

  if (now !== undefined) {
    vi.setSystemTime(now);
  }
  await applySchedule(ctx, resources);

  return {
    events,
    ctx,
    timer,
    stops,
    dispatch,
    store: fake,
    setPaused(value: boolean) {
      paused.value = value;
    },
    setDispatchResult(reason: 'busy' | 'quota' | null) {
      dispatchResult.reason = reason;
    },
    async command(op, payload = {}) {
      for (const handler of [...(listeners.get(COMMAND_EVENT) ?? [])]) {
        await handler({ op, ...payload });
      }
      await flushMicrotasks();
    },
    async tick() {
      await scheduleTickOf(timer).fn();
    },
    unload() {
      for (const stop of stops.splice(0)) {
        stop?.();
      }
    },
  };
}

const TASK_BOARD_STATE_EVENT = 'task-board/state';
/** 当前挂着的调度节拍：timeouts 里最后一支没被收回的（补跑兜底排得早，排在前面）。 */
function scheduleTickOf(timer: ReturnType<typeof makeFakeTimer>): FakeTimerHandle {
  const live = [...timer.timeouts].reverse().find((handle) => !handle.disposed);
  if (live === undefined) {
    throw new Error('调度定时器没有挂起');
  }
  return live;
}
async function flushMicrotasks(): Promise<void> {
  for (let index = 0; index < 8; index += 1) {
    await Promise.resolve();
  }
}
function boardTasksOf(harness: Harness): Record<string, unknown>[] {
  return harness.dispatch.payloads.map((payload) => ({
    id: String(payload['taskId']),
    status: 'queued',
  }));
}
async function settleOnBoard(harness: Harness, tasks?: Record<string, unknown>[]): Promise<void> {
  harness.ctx.emit(TASK_BOARD_STATE_EVENT, {
    pluginId: 'task-board',
    state: { tasks: tasks ?? boardTasksOf(harness) },
  });
  await flushMicrotasks();
}
function noticesOf(harness: Harness): Record<string, unknown>[] {
  return harness.events
    .filter((event) => event.event === NOTICE_EVENT)
    .map((event) => event.payload)
    .filter(isRecord);
}

function baseRecord(id: string, overrides: Partial<ScheduleRecord> = {}): ScheduleRecord {
  return {
    id,
    cron: '*/1 * * * *',
    timezone: 'UTC',
    text: '检查队列',
    memberId: 'member-1',
    sessionMode: 'new',
    sessionId: null,
    worktree: null,
    catchUp: 'skip',
    paused: false,
    createdAt: '2026-11-19T00:00:00.000Z',
    lastRun: null,
    resumedAt: null,
    anchorAt: null,
    ...overrides,
  };
}

describe('schedule 插件定时任务', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('到点派一次，下一个 30 秒不重复', async () => {
    vi.setSystemTime(new Date('2026-11-19T00:00:00.000Z'));
    const harness = await makeHarness({
      seed: [baseRecord('tick-1', { cron: '*/1 * * * *', timezone: 'UTC', catchUp: 'skip' })],
    });

    vi.setSystemTime(new Date('2026-11-19T00:01:00.000Z'));
    await harness.tick();
    expect(harness.dispatch.count).toBe(1);
    expect(harness.dispatch.payloads[0]).toMatchObject({
      memberId: 'member-1',
      title: '定时：检查队列',
      text: '检查队列',
    });
    expect(harness.store.rows.get('tick-1')?.lastRun).toBe(null);
    await settleOnBoard(harness);
    expect(harness.store.rows.get('tick-1')?.lastRun).toBe('2026-11-19T00:01:00.000Z');

    vi.setSystemTime(new Date('2026-11-19T00:01:30.000Z'));
    await harness.tick();
    expect(harness.dispatch.count).toBe(1);
  });

  it('暂停的调度条目不派活', async () => {
    vi.setSystemTime(new Date('2026-11-19T00:00:00.000Z'));
    const harness = await makeHarness({
      seed: [baseRecord('paused-1', { paused: true, catchUp: 'skip' })],
    });

    vi.setSystemTime(new Date('2026-11-19T00:01:00.000Z'));
    await harness.tick();
    expect(harness.dispatch.count).toBe(0);
  });

  it('latest 的启动补跑派一次', async () => {
    const harness = await makeHarness({
      now: new Date('2026-11-19T00:05:00.000Z'),
      seed: [
        baseRecord('latest-1', {
          cron: '*/1 * * * *',
          timezone: 'UTC',
          catchUp: 'latest',
          lastRun: '2026-11-19T00:00:00.000Z',
        }),
      ],
    });

    expect(harness.dispatch.count).toBe(0);
    harness.ctx.emit(TASK_BOARD_STATE_EVENT, { pluginId: 'task-board', state: { tasks: [] } });
    await flushMicrotasks();
    expect(harness.dispatch.count).toBe(1);
    expect(harness.dispatch.payloads[0]).toMatchObject({
      memberId: 'member-1',
      title: '定时：检查队列',
    });
    expect(harness.store.rows.get('latest-1')?.lastRun).toBe('2026-11-19T00:00:00.000Z');
    await settleOnBoard(harness);
    expect(harness.store.rows.get('latest-1')?.lastRun).toBe('2026-11-19T00:04:00.000Z');
  });

  it('醒来补跑按 missedOnStartup 规则只补 latest 的最近一次，skip 不补', async () => {
    const harness = await makeHarness({
      now: new Date('2026-11-19T00:05:00.000Z'),
      seed: [
        baseRecord('wake-latest', {
          catchUp: 'latest',
          lastRun: '2026-11-19T00:00:00.000Z',
        }),
        baseRecord('wake-skip', {
          catchUp: 'skip',
          lastRun: '2026-11-19T00:00:00.000Z',
        }),
      ],
    });

    await harness.command('schedule-catch-up');

    expect(harness.dispatch.count).toBe(1);
    expect(harness.dispatch.payloads[0]).toMatchObject({
      taskId: `sched-wake-latest-${new Date('2026-11-19T00:04:00.000Z').getTime()}`,
      title: '定时：检查队列',
    });
    expect(harness.store.rows.get('wake-latest')?.anchorAt).toBe('2026-11-19T00:05:00.000Z');
    expect(harness.store.rows.get('wake-skip')?.anchorAt).toBe('2026-11-19T00:05:00.000Z');
  });

  it('30 秒内连着唤醒两次只补一次', async () => {
    const harness = await makeHarness({
      now: new Date('2026-11-19T00:05:00.000Z'),
      seed: [
        baseRecord('wake-twice', {
          catchUp: 'latest',
          lastRun: '2026-11-19T00:00:00.000Z',
        }),
      ],
    });

    await harness.command('schedule-catch-up');
    await harness.command('schedule-resume', {
      id: 'wake-twice',
      at: '2026-11-19T00:05:00.000Z',
      runNow: false,
    });

    vi.setSystemTime(new Date('2026-11-19T00:05:29.000Z'));
    await harness.command('schedule-catch-up');
    expect(harness.dispatch.count).toBe(1);

    vi.setSystemTime(new Date('2026-11-19T00:06:30.000Z'));
    await harness.command('schedule-catch-up');
    expect(harness.dispatch.count).toBe(2);
  });

  it('全局暂停时启动补跑和醒来补跑都不补', async () => {
    const harness = await makeHarness({
      now: new Date('2026-11-19T00:05:00.000Z'),
      seed: [
        baseRecord('global-paused', {
          catchUp: 'latest',
          lastRun: '2026-11-19T00:00:00.000Z',
        }),
      ],
    });

    harness.setPaused(true);
    await settleOnBoard(harness, []);
    await harness.command('schedule-catch-up');

    expect(harness.dispatch.count).toBe(0);
    expect(harness.store.rows.get('global-paused')?.anchorAt).toBeNull();
  });

  it('派活整体暂停期间错过的 latest，恢复后补最近一次且只补一次', async () => {
    const harness = await makeHarness({
      now: new Date('2026-11-19T00:05:00.000Z'),
      seed: [
        baseRecord('resume-latest', {
          catchUp: 'latest',
          lastRun: '2026-11-19T00:00:00.000Z',
        }),
      ],
    });

    harness.setPaused(true);
    await settleOnBoard(harness, []);
    await harness.command('schedule-catch-up');
    expect(harness.dispatch.count).toBe(0);
    expect(harness.store.rows.get('resume-latest')?.anchorAt).toBeNull();

    harness.setPaused(false);
    // 暂停转恢复由节拍认出来：第一拍补跑，第二拍不再补。
    await harness.tick();
    await flushMicrotasks();
    await harness.tick();
    await flushMicrotasks();

    expect(harness.dispatch.count).toBe(1);
    expect(harness.dispatch.payloads[0]?.['taskId']).toBe(
      `sched-resume-latest-${Date.parse('2026-11-19T00:04:00.000Z')}`,
    );
    expect(harness.store.rows.get('resume-latest')?.anchorAt).toBe('2026-11-19T00:05:00.000Z');
  });

  it('补跑遇成员忙被拒：错过不丢、锚点不前移，成员空了重派同一 taskId 一次', async () => {
    const harness = await makeHarness({
      now: new Date('2026-11-19T00:05:00.000Z'),
      seed: [
        baseRecord('busy-catchup', {
          catchUp: 'latest',
          lastRun: '2026-11-19T00:00:00.000Z',
        }),
      ],
    });

    harness.setDispatchResult('busy');
    await harness.command('schedule-catch-up');
    expect(harness.dispatch.payloads).toHaveLength(0);
    expect(harness.store.rows.get('busy-catchup')?.lastRun).toBe('2026-11-19T00:00:00.000Z');
    expect(harness.store.rows.get('busy-catchup')?.anchorAt).toBeNull();

    harness.setDispatchResult(null);
    await harness.tick();
    await flushMicrotasks();

    expect(harness.dispatch.payloads).toHaveLength(1);
    expect(harness.dispatch.payloads[0]?.['taskId']).toBe(
      `sched-busy-catchup-${Date.parse('2026-11-19T00:04:00.000Z')}`,
    );
    expect(harness.store.rows.get('busy-catchup')?.anchorAt).toBe('2026-11-19T00:05:00.000Z');

    // 重派成功后再来一拍，不重复派同一次。
    await harness.tick();
    await flushMicrotasks();
    expect(harness.dispatch.payloads).toHaveLength(1);
  });

  it('上一次没结束时等待空闲，不记成已跑', async () => {
    vi.setSystemTime(new Date('2026-11-19T00:00:00.000Z'));
    const harness = await makeHarness({
      seed: [baseRecord('skip-1', { cron: '*/1 * * * *', timezone: 'UTC', catchUp: 'skip' })],
    });

    harness.setDispatchResult('busy');

    vi.setSystemTime(new Date('2026-11-19T00:01:00.000Z'));
    await harness.tick();

    expect(harness.dispatch.count).toBe(0);
    expect(noticesOf(harness).some((item) => item['kind'] === 'schedule_running')).toBe(true);
    expect(harness.store.rows.get('skip-1')?.lastRun).toBeNull();
  });

  it('成员额度有问题时也等一等，不记成已跑', async () => {
    vi.setSystemTime(new Date('2026-11-19T00:00:00.000Z'));
    const harness = await makeHarness({
      seed: [baseRecord('quota-1', { cron: '*/1 * * * *', timezone: 'UTC', catchUp: 'skip' })],
    });

    harness.setDispatchResult('quota');

    vi.setSystemTime(new Date('2026-11-19T00:01:00.000Z'));
    await harness.tick();

    expect(harness.dispatch.count).toBe(0);
    expect(
      noticesOf(harness).some(
        (item) => item['kind'] === 'schedule_running' && String(item['message']).includes('额度'),
      ),
    ).toBe(true);
    expect(harness.store.rows.get('quota-1')?.lastRun).toBeNull();
  });

  it('定时条目带工作副本时，把 worktree 交给派活', async () => {
    vi.setSystemTime(new Date('2026-11-19T00:00:00.000Z'));
    const harness = await makeHarness({
      seed: [
        baseRecord('wt-sched-1', {
          cron: '*/1 * * * *',
          timezone: 'UTC',
          worktree: 'wt-1',
          catchUp: 'skip',
        }),
      ],
    });

    vi.setSystemTime(new Date('2026-11-19T00:01:00.000Z'));
    await harness.tick();

    expect(harness.dispatch.count).toBe(1);
    expect(harness.dispatch.payloads[0]?.['worktree']).toBe('wt-1');
  });

  it('卸载后定时器不再触发，也不再排下一次', async () => {
    vi.setSystemTime(new Date('2026-11-19T00:00:00.000Z'));
    const harness = await makeHarness({
      seed: [baseRecord('unload-1', { cron: '*/1 * * * *', timezone: 'UTC', catchUp: 'skip' })],
    });

    const scheduleTick = scheduleTickOf(harness.timer);
    expect(scheduleTick.disposed).toBe(false);

    harness.unload();

    expect(scheduleTick.disposed).toBe(true);
    const armedCount = harness.timer.timeouts.length;
    // 卸载后把挂起的那支硬拉一把：不派活，也不再排下一次。
    vi.setSystemTime(new Date('2026-11-19T00:01:00.000Z'));
    await scheduleTick.fn();
    await flushMicrotasks();
    expect(harness.dispatch.count).toBe(0);
    expect(harness.timer.timeouts.length).toBe(armedCount);
  });
});

describe('schedule 插件定时任务的任务中心确认', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('任务中心晚于定时任务插件装载：装载时不派，首帧后补跑一次，确认后才记账', async () => {
    const harness = await makeHarness({
      now: new Date('2026-11-19T00:05:00.000Z'),
      seed: [
        baseRecord('late-1', {
          cron: '*/1 * * * *',
          timezone: 'UTC',
          catchUp: 'latest',
          lastRun: '2026-11-19T00:00:00.000Z',
        }),
      ],
    });

    expect(harness.dispatch.count).toBe(0);

    await settleOnBoard(harness, []);
    expect(harness.dispatch.count).toBe(1);
    expect(harness.store.rows.get('late-1')?.lastRun).toBe('2026-11-19T00:00:00.000Z');

    await settleOnBoard(harness, [
      { id: String(harness.dispatch.payloads[0]?.['taskId']), status: 'queued' },
    ]);
    expect(harness.store.rows.get('late-1')?.lastRun).toBe('2026-11-19T00:04:00.000Z');

    await settleOnBoard(harness, []);
    expect(harness.dispatch.count).toBe(1);
  });

  it('派活报错不记 lastRun，下一分钟照样补', async () => {
    vi.setSystemTime(new Date('2026-11-19T00:00:00.000Z'));
    const attempts: Record<string, unknown>[] = [];
    const harness = await makeHarness({
      seed: [baseRecord('fail-1', { cron: '*/1 * * * *', timezone: 'UTC', catchUp: 'skip' })],
      dispatchTask: (payload) => {
        attempts.push(payload);
        return Promise.reject(new Error('假失败'));
      },
    });

    vi.setSystemTime(new Date('2026-11-19T00:01:00.000Z'));
    await harness.tick();
    expect(attempts.length).toBe(1);
    expect(harness.store.rows.get('fail-1')?.lastRun).toBe(null);

    await settleOnBoard(harness);
    expect(harness.store.rows.get('fail-1')?.lastRun).toBe(null);

    vi.setSystemTime(new Date('2026-11-19T00:02:00.000Z'));
    await harness.tick();
    expect(attempts.length).toBe(2);
  });

  it('任务中心一直没回状态：超时后按计划时刻记账，同一次不再补派', async () => {
    vi.setSystemTime(new Date('2026-11-19T00:00:00.000Z'));
    const harness = await makeHarness({
      seed: [baseRecord('lost-1', { cron: '*/1 * * * *', timezone: 'UTC', catchUp: 'skip' })],
    });

    vi.setSystemTime(new Date('2026-11-19T00:01:00.000Z'));
    await harness.tick();
    expect(harness.dispatch.count).toBe(1);
    expect(harness.store.rows.get('lost-1')?.lastRun).toBe(null);

    vi.setSystemTime(new Date('2026-11-19T00:01:20.000Z'));
    await settleOnBoard(harness, []);
    expect(harness.store.rows.get('lost-1')?.lastRun).toBe('2026-11-19T00:01:00.000Z');

    // 00:01 那一次已按计划时刻记账，下一拍不再把它补派一遍；00:02 派出的是新的一次。
    vi.setSystemTime(new Date('2026-11-19T00:02:00.000Z'));
    await harness.tick();
    expect(harness.dispatch.payloads).toHaveLength(2);
    expect(
      harness.dispatch.payloads.filter(
        (payload) => payload['taskId'] === `sched-lost-1-${Date.parse('2026-11-19T00:01:00.000Z')}`,
      ),
    ).toHaveLength(1);
    expect(harness.dispatch.payloads[1]?.['taskId']).toBe(
      `sched-lost-1-${Date.parse('2026-11-19T00:02:00.000Z')}`,
    );
  });
});

describe('schedule 插件定时任务的节拍', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('整点条目排在到点那一刻派出，误差不超过 1 秒', async () => {
    vi.setSystemTime(new Date('2026-11-19T00:00:00.000Z'));
    const harness = await makeHarness({
      seed: [baseRecord('beat-1', { cron: '*/1 * * * *', timezone: 'UTC', catchUp: 'skip' })],
    });

    const scheduleTick = scheduleTickOf(harness.timer);
    // 排的就是下一次到点 00:01:00 整，不是 30 秒轮询撞上的。
    expect(scheduleTick.armedAt + scheduleTick.ms).toBe(Date.parse('2026-11-19T00:01:00.000Z'));

    vi.setSystemTime(new Date('2026-11-19T00:01:00.000Z'));
    await harness.tick();
    expect(harness.dispatch.count).toBe(1);
    expect(harness.dispatch.payloads[0]?.['taskId']).toBe(
      `sched-beat-1-${Date.parse('2026-11-19T00:01:00.000Z')}`,
    );
  });

  it('没有条目时每 60 秒看一次', async () => {
    vi.setSystemTime(new Date('2026-11-19T00:00:00.000Z'));
    const harness = await makeHarness();

    let scheduleTick = scheduleTickOf(harness.timer);
    expect(scheduleTick.ms).toBe(60_000);
    expect(scheduleTick.armedAt + scheduleTick.ms).toBe(Date.parse('2026-11-19T00:01:00.000Z'));

    vi.setSystemTime(new Date('2026-11-19T00:01:00.000Z'));
    await harness.tick();
    scheduleTick = scheduleTickOf(harness.timer);
    expect(scheduleTick.ms).toBe(60_000);
    expect(harness.dispatch.count).toBe(0);

    vi.setSystemTime(new Date('2026-11-19T00:02:00.000Z'));
    await harness.tick();
    expect(scheduleTickOf(harness.timer).ms).toBe(60_000);
    expect(harness.dispatch.count).toBe(0);
  });

  it('新建条目马上重排，不等满 60 秒', async () => {
    vi.setSystemTime(new Date('2026-11-19T00:00:30.000Z'));
    const harness = await makeHarness();

    const staleTick = scheduleTickOf(harness.timer);
    expect(staleTick.armedAt + staleTick.ms).toBe(Date.parse('2026-11-19T00:01:30.000Z'));

    await harness.command('schedule-add', {
      id: 'beat-new',
      cron: '*/1 * * * *',
      timezone: 'UTC',
      text: '来活了',
      memberId: 'member-1',
      sessionMode: 'new',
      catchUp: 'skip',
      at: '2026-11-19T00:00:30.000Z',
    });

    expect(staleTick.disposed).toBe(true);
    const scheduleTick = scheduleTickOf(harness.timer);
    expect(scheduleTick.armedAt + scheduleTick.ms).toBe(Date.parse('2026-11-19T00:01:00.000Z'));

    vi.setSystemTime(new Date('2026-11-19T00:01:00.000Z'));
    await harness.tick();
    expect(harness.dispatch.count).toBe(1);
    expect(harness.dispatch.payloads[0]).toMatchObject({ text: '来活了' });
  });

  it('暂停、恢复、删除条目后也重排', async () => {
    vi.setSystemTime(new Date('2026-11-19T00:00:30.000Z'));
    const harness = await makeHarness();
    await harness.command('schedule-add', {
      id: 'beat-move',
      cron: '*/1 * * * *',
      timezone: 'UTC',
      text: '检查队列',
      memberId: 'member-1',
      sessionMode: 'new',
      catchUp: 'skip',
      at: '2026-11-19T00:00:30.000Z',
    });

    // 暂停后没有到点条目了，回落 60 秒。
    await harness.command('schedule-pause', { id: 'beat-move' });
    let scheduleTick = scheduleTickOf(harness.timer);
    expect(scheduleTick.ms).toBe(60_000);

    // 恢复后按新的下一次到点排（runNow:false 只恢复不当场跑，这里只看节拍怎么排）。
    await harness.command('schedule-resume', {
      id: 'beat-move',
      at: '2026-11-19T00:00:40.000Z',
      runNow: false,
    });
    scheduleTick = scheduleTickOf(harness.timer);
    expect(scheduleTick.armedAt + scheduleTick.ms).toBe(Date.parse('2026-11-19T00:01:00.000Z'));

    // 删掉后回到 60 秒。
    await harness.command('schedule-remove', { id: 'beat-move' });
    expect(scheduleTickOf(harness.timer).ms).toBe(60_000);
  });

  it('不挂固定间隔，只排递归的调度节拍', async () => {
    vi.setSystemTime(new Date('2026-11-19T00:00:00.000Z'));
    const harness = await makeHarness({
      seed: [baseRecord('beat-split', { cron: '*/1 * * * *', timezone: 'UTC', catchUp: 'skip' })],
    });

    // 定时任务插件自己只挂一支递归的 setTimeout，不挂固定间隔。
    expect(harness.timer.intervals.length).toBe(0);

    // 到点那一刻才派。
    vi.setSystemTime(new Date('2026-11-19T00:01:00.000Z'));
    await harness.tick();
    expect(harness.dispatch.count).toBe(1);
  });
});
