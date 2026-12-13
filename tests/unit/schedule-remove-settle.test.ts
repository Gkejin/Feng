import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ScheduleRecord } from '../../packages/contracts/src/index';

const scheduleUrl = new URL('../../plugins/schedule/server/index.mjs', import.meta.url).href;
const { default: applySchedule } = (await import(scheduleUrl)) as {
  default: (ctx: unknown, resources: unknown) => Promise<unknown>;
};

const COMMAND_EVENT = 'schedule/command';
const STATE_EVENT = 'schedule/state';
const NOTICE_EVENT = 'schedule/notice';
const BOARD_STATE_EVENT = 'task-board/state';
const STORE_SERVICE = 'dispatch:schedules-store';
const DISPATCH_SERVICE = 'dispatch:service';

type Listener = (payload: Record<string, unknown>) => void | Promise<void>;

interface HarnessEvent {
  event: string;
  payload: Record<string, unknown>;
}

interface HarnessOptions {
  failPut?: boolean;
  failRemove?: boolean;
}

interface Harness {
  rows: Map<string, ScheduleRecord>;
  events: HarnessEvent[];
  payloads: Record<string, unknown>[];
  command(payload: Record<string, unknown>): Promise<void>;
  tick(): Promise<void>;
  board(tasks: Record<string, unknown>[]): Promise<void>;
  unload(): void;
}

function baseRecord(id: string, overrides: Partial<ScheduleRecord> = {}): ScheduleRecord {
  return {
    id,
    cron: '*/10 * * * *',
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

async function makeHarness(seed: ScheduleRecord[], options: HarnessOptions = {}): Promise<Harness> {
  const rows = new Map<string, ScheduleRecord>(seed.map((record) => [record.id, { ...record }]));
  const listeners = new Map<string, Listener[]>();
  const events: HarnessEvent[] = [];
  const payloads: Record<string, unknown>[] = [];
  const stops: (() => void)[] = [];

  const put = (record: ScheduleRecord): void => {
    if (options.failPut === true) throw new Error('存档写失败');
    rows.set(record.id, { ...record });
  };
  const store = {
    list: () => [...rows.values()].map((record) => ({ ...record })),
    put,
    upsert: put,
    remove: (id: string): boolean => {
      if (options.failRemove === true) throw new Error('存档删除失败');
      return rows.delete(id);
    },
  };

  const ctx: Record<string, unknown> = {
    emit(event: string, payload: Record<string, unknown>) {
      events.push({ event, payload });
      for (const handler of [...(listeners.get(event) ?? [])]) void handler(payload);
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
      if (typeof stop === 'function') stops.push(stop);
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

  let tickFn: () => void | Promise<void> = () => undefined;
  const timer = {
    setInterval: () => ({ dispose: () => undefined }),
    setTimeout(fn: () => void | Promise<void>) {
      tickFn = fn;
      return { dispose: () => undefined };
    },
  };
  await applySchedule(ctx, { timer });

  const flush = async (): Promise<void> => {
    for (let index = 0; index < 8; index += 1) await Promise.resolve();
  };

  return {
    rows,
    events,
    payloads,
    async command(payload) {
      for (const handler of [...(listeners.get(COMMAND_EVENT) ?? [])]) {
        await handler(payload);
      }
      await flush();
    },
    async tick() {
      await tickFn();
      await flush();
    },
    async board(tasks) {
      for (const handler of [...(listeners.get(BOARD_STATE_EVENT) ?? [])]) {
        await handler({ pluginId: 'task-board', state: { tasks } });
      }
      await flush();
    },
    unload() {
      for (const stop of stops.splice(0)) stop?.();
    },
  };
}

function noticesOf(harness: Harness): Record<string, unknown>[] {
  return harness.events
    .filter((event) => event.event === NOTICE_EVENT)
    .map((event) => event.payload);
}

function memoryOf(harness: Harness): ScheduleRecord[] {
  const states = harness.events.filter((event) => event.event === STATE_EVENT);
  const state = states[states.length - 1]?.payload['state'];
  if (typeof state !== 'object' || state === null) return [];
  const schedules = (state as Record<string, unknown>)['schedules'];
  return Array.isArray(schedules) ? (schedules as ScheduleRecord[]) : [];
}

describe('定时任务：删掉的条目不打断同帧结账，存档写失败不改内存', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-11-19T00:10:00.000Z'));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('派出后删掉的条目确认回来静默丢弃，同帧另一条照常结账并落盘', async () => {
    const harness = await makeHarness([baseRecord('gone-1'), baseRecord('kept-1')]);

    await harness.tick();
    const plannedAt = Date.parse('2026-11-19T00:10:00.000Z');
    const goneTask = `sched-gone-1-${plannedAt}`;
    const keptTask = `sched-kept-1-${plannedAt}`;
    expect(harness.payloads.map((payload) => payload['taskId'])).toEqual([goneTask, keptTask]);
    expect(harness.rows.get('kept-1')?.lastRun).toBeNull();

    await harness.command({ op: 'schedule-remove', id: 'gone-1' });
    expect(harness.rows.has('gone-1')).toBe(false);
    expect(memoryOf(harness).map((record) => record.id)).toEqual(['kept-1']);

    const noticesBefore = noticesOf(harness).length;
    await harness.board([{ id: goneTask }, { id: keptTask }]);

    // 已删条目的回帧被静默丢弃：没有新提醒，也没被写回存档。
    expect(noticesOf(harness)).toHaveLength(noticesBefore);
    expect(harness.rows.has('gone-1')).toBe(false);
    // 同一帧里留下来的条目按计划时刻结账，并已落盘。
    expect(harness.rows.get('kept-1')?.lastRun).toBe('2026-11-19T00:10:00.000Z');
    // 回帧本身不发状态事件，查一次列表让内存表也播报出来。
    await harness.command({ op: 'schedule-list' });
    expect(memoryOf(harness).find((record) => record.id === 'kept-1')?.lastRun).toBe(
      '2026-11-19T00:10:00.000Z',
    );
    harness.unload();
  });

  it('存档写失败时新增、暂停、恢复都不改内存，并发提醒', async () => {
    const harness = await makeHarness([baseRecord('mem-1')], { failPut: true });

    await harness.command({
      op: 'schedule-add',
      at: '2026-11-19T00:20:00.000Z',
      cron: '*/10 * * * *',
      timezone: 'UTC',
      text: '新增的活',
      memberId: 'member-1',
    });
    expect(memoryOf(harness).map((record) => record.id)).toEqual(['mem-1']);
    expect(harness.rows.size).toBe(1);

    await harness.command({ op: 'schedule-pause', id: 'mem-1' });
    expect(memoryOf(harness).find((record) => record.id === 'mem-1')?.paused).toBe(false);
    expect(harness.rows.get('mem-1')?.paused).toBe(false);

    await harness.command({
      op: 'schedule-resume',
      id: 'mem-1',
      at: '2026-11-19T00:30:00.000Z',
    });
    expect(memoryOf(harness).find((record) => record.id === 'mem-1')?.resumedAt).toBeNull();
    expect(harness.rows.get('mem-1')?.resumedAt).toBeNull();

    expect(noticesOf(harness).length).toBeGreaterThanOrEqual(3);
    harness.unload();
  });

  it('存档删除失败时内存里的条目还在，并发提醒', async () => {
    const harness = await makeHarness([baseRecord('rm-1')], { failRemove: true });

    await harness.command({ op: 'schedule-remove', id: 'rm-1' });

    expect(harness.rows.has('rm-1')).toBe(true);
    expect(memoryOf(harness).map((record) => record.id)).toEqual(['rm-1']);
    expect(noticesOf(harness).length).toBeGreaterThanOrEqual(1);
    harness.unload();
  });
});
