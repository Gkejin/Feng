import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ScheduleRecord } from '../../packages/contracts/src/index';

const scheduleUrl = new URL('../../plugins/schedule/server/index.mjs', import.meta.url).href;
const { default: applySchedule } = (await import(scheduleUrl)) as {
  default: (ctx: unknown, resources: unknown) => Promise<unknown>;
};

const STORE_SERVICE = 'dispatch:schedules-store';
const DISPATCH_SERVICE = 'dispatch:service';
const COMMAND_EVENT = 'schedule/command';

type Listener = (payload: Record<string, unknown>) => void | Promise<void>;

function wakeRecord(id: string, catchUp: 'skip' | 'latest'): ScheduleRecord {
  return {
    id,
    cron: '*/1 * * * *',
    timezone: 'UTC',
    text: '检查队列',
    memberId: 'member-1',
    sessionMode: 'new',
    sessionId: null,
    worktree: null,
    catchUp,
    paused: false,
    createdAt: '2026-11-19T00:00:00.000Z',
    // 睡前最后一次跑过 00:00，03:00 醒来期间错过 179 次。
    lastRun: '2026-11-19T00:00:00.000Z',
    resumedAt: null,
    anchorAt: null,
  };
}

function onceADayRecord(id: string, catchUp: 'skip' | 'latest'): ScheduleRecord {
  return {
    ...wakeRecord(id, catchUp),
    cron: '0 18 * * *',
    createdAt: '2026-11-17T00:00:00.000Z',
    // 17 日 18:00 跑过，到 19 日中午只错过 18 日 18:00 一次。
    lastRun: '2026-11-17T18:00:00.000Z',
  };
}

interface TimerHandle {
  fn: () => void | Promise<void>;
  disposed: boolean;
}

interface Harness {
  rows: Map<string, ScheduleRecord>;
  payloads: Record<string, unknown>[];
  timers: TimerHandle[];
  unload(): void;
  tick(): Promise<void>;
  command(op: string): Promise<void>;
  releasePut(): void;
}

async function makeHarness(
  seed: ScheduleRecord[],
  options: { slowPut?: boolean } = {},
): Promise<Harness> {
  const rows = new Map(seed.map((record) => [record.id, { ...record }]));
  const listeners = new Map<string, Listener[]>();
  const payloads: Record<string, unknown>[] = [];
  const stops: (() => void)[] = [];
  const timers: TimerHandle[] = [];
  let releasePut: (() => void) | null = null;
  const put = async (record: ScheduleRecord): Promise<void> => {
    if (options.slowPut === true) {
      await new Promise<void>((resolve) => {
        releasePut = resolve;
      });
    }
    rows.set(record.id, { ...record });
  };
  const store = {
    list: () => [...rows.values()].map((record) => ({ ...record })),
    put,
    upsert: put,
    remove: (id: string) => rows.delete(id),
  };
  const ctx: Record<string, unknown> = {
    emit() {
      return undefined;
    },
    on(event: string, handler: Listener) {
      const current = [...(listeners.get(event) ?? []), handler];
      listeners.set(event, current);
      return () =>
        listeners.set(
          event,
          current.filter((item) => item !== handler),
        );
    },
    effect(run: () => (() => void) | void) {
      const stop = run();
      if (typeof stop === 'function') {
        stops.push(stop);
      }
      return stop;
    },
    [STORE_SERVICE]: store,
    [DISPATCH_SERVICE]: {
      paused: () => false,
      dispatchScheduled(payload: Record<string, unknown>) {
        payloads.push({ ...payload });
        return Promise.resolve({ ok: true });
      },
    },
  };
  const timer = {
    setInterval: () => ({ dispose: () => undefined }),
    setTimeout(fn: () => void | Promise<void>) {
      const handle: TimerHandle = { fn, disposed: false };
      timers.push(handle);
      return {
        dispose: () => {
          handle.disposed = true;
        },
      };
    },
  };
  await applySchedule(ctx, { timer });

  const flush = async (): Promise<void> => {
    for (let index = 0; index < 8; index += 1) await Promise.resolve();
  };

  return {
    rows,
    payloads,
    timers,
    unload() {
      for (const stop of stops.splice(0)) stop?.();
    },
    async tick() {
      const live = [...timers].reverse().find((handle) => !handle.disposed);
      if (live === undefined) throw new Error('没有挂起的调度节拍');
      await live.fn();
      await flush();
    },
    async command(op: string) {
      for (const handler of [...(listeners.get(COMMAND_EVENT) ?? [])]) {
        await handler({ op });
      }
      await flush();
    },
    // 给锁用例用：放行补跑里卡住的存档写入。
    releasePut: () => releasePut?.(),
  };
}

const wakeAt = '2026-11-19T03:00:00.000Z';
const latestMiss = '2026-11-19T02:59:00.000Z';

describe('睡眠醒来：同一次错过只由 schedule-catch-up 补一次', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-11-19T00:00:00.000Z'));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('节拍先于 catch-up：节拍不派错过的，catch-up 派一次后再拍也不重派', async () => {
    const harness = await makeHarness([wakeRecord('wake-latest', 'latest')]);

    // 睡了三小时，醒来的第一拍先到：这里不能把 179 次错过里的任何一次派出去。
    vi.setSystemTime(new Date(wakeAt));
    await harness.tick();
    expect(harness.payloads).toHaveLength(0);

    // 外壳随后发来的 schedule-catch-up 才补，且只补最近那一次。
    await harness.command('schedule-catch-up');
    expect(harness.payloads).toHaveLength(1);
    expect(harness.payloads[0]?.['taskId']).toBe(`sched-wake-latest-${Date.parse(latestMiss)}`);
    expect(harness.rows.get('wake-latest')?.anchorAt).toBe(wakeAt);

    await harness.tick();
    expect(harness.payloads).toHaveLength(1);
    harness.unload();
  });

  it('skip 档醒来不补：节拍和 catch-up 都不派，锚点挪到醒来时刻', async () => {
    const harness = await makeHarness([wakeRecord('wake-skip', 'skip')]);

    vi.setSystemTime(new Date(wakeAt));
    await harness.tick();
    await harness.command('schedule-catch-up');

    expect(harness.payloads).toHaveLength(0);
    expect(harness.rows.get('wake-skip')?.anchorAt).toBe(wakeAt);
    harness.unload();
  });

  it('latest 档只补最近一次，补跑按错过时刻而不是醒来时刻记账', async () => {
    const harness = await makeHarness([wakeRecord('wake-once', 'latest')]);

    vi.setSystemTime(new Date(wakeAt));
    await harness.command('schedule-catch-up');

    expect(harness.payloads).toHaveLength(1);
    expect(harness.payloads[0]?.['taskId']).toBe(`sched-wake-once-${Date.parse(latestMiss)}`);
    harness.unload();
  });

  it('补跑进行中节拍不派：两路共用一把锁', async () => {
    const harness = await makeHarness([wakeRecord('wake-lock', 'latest')], { slowPut: true });

    // 00:01 正好到点，没有错过：补跑本身不派，但会卡在存档写入上，锁还握着。
    // 这时节拍若不看锁，就会把这条正点到点的活派出去。
    vi.setSystemTime(new Date('2026-11-19T00:01:00.000Z'));
    const catchUp = harness.command('schedule-catch-up');
    await harness.tick();
    expect(harness.payloads).toHaveLength(0);

    harness.releasePut();
    await catchUp;
    harness.unload();
  });

  it('只错过一次：先节拍后补跑、先补跑后节拍，都只派一条', async () => {
    const now = new Date('2026-11-19T12:00:00.000Z');
    const missedAt = Date.parse('2026-11-18T18:00:00.000Z');

    const tickFirst = await makeHarness([onceADayRecord('once-tick-first', 'latest')]);
    vi.setSystemTime(now);
    await tickFirst.tick();
    expect(tickFirst.payloads).toHaveLength(1);
    await tickFirst.command('schedule-catch-up');
    expect(tickFirst.payloads).toHaveLength(1);
    expect(tickFirst.payloads[0]?.['taskId']).toBe(`sched-once-tick-first-${missedAt}`);
    tickFirst.unload();

    const catchUpFirst = await makeHarness([onceADayRecord('once-catchup-first', 'latest')]);
    vi.setSystemTime(now);
    await catchUpFirst.command('schedule-catch-up');
    expect(catchUpFirst.payloads).toHaveLength(1);
    await catchUpFirst.tick();
    expect(catchUpFirst.payloads).toHaveLength(1);
    expect(catchUpFirst.payloads[0]?.['taskId']).toBe(`sched-once-catchup-first-${missedAt}`);
    catchUpFirst.unload();
  });
});
