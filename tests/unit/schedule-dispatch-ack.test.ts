import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ScheduleRecord, SchedulesStore } from '../../packages/contracts/src/index';

const scheduleUrl = new URL('../../plugins/schedule/server/index.mjs', import.meta.url).href;
const { default: applySchedule } = (await import(scheduleUrl)) as {
  default: (ctx: unknown, resources: unknown) => Promise<unknown>;
};

const NOTICE_EVENT = 'schedule/notice';
const STORE_SERVICE = 'dispatch:schedules-store';
const DISPATCH_SERVICE = 'dispatch:service';
const BOARD_STATE_EVENT = 'task-board/state';

type Listener = (payload: Record<string, unknown>) => void | Promise<void>;

interface HarnessEvent {
  event: string;
  payload: Record<string, unknown>;
}

interface Harness {
  events: HarnessEvent[];
  payloads: Record<string, unknown>[];
  rows: Map<string, ScheduleRecord>;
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

async function makeHarness(seed: ScheduleRecord[]): Promise<Harness> {
  const rows = new Map<string, ScheduleRecord>(seed.map((r) => [r.id, { ...r }]));
  const put = (r: ScheduleRecord): void => {
    rows.set(r.id, { ...r });
  };
  const store: SchedulesStore = {
    list: () => [...rows.values()].map((r) => ({ ...r })),
    put,
    upsert: put,
    remove: (id) => rows.delete(id),
  };
  const listeners = new Map<string, Listener[]>();
  const events: HarnessEvent[] = [];
  const payloads: Record<string, unknown>[] = [];
  const stops: (() => void)[] = [];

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

  let tickFn: () => void = () => undefined;
  const timer = {
    setInterval: () => ({ dispose: () => undefined }),
    setTimeout(fn: () => void) {
      tickFn = fn;
      return { dispose: () => undefined };
    },
  };
  await applySchedule(ctx, {
    dataDir: '/data/schedule',
    pluginDir: '/plugins/schedule',
    timer,
  });

  const flush = async (): Promise<void> => {
    for (let index = 0; index < 8; index += 1) await Promise.resolve();
  };

  return {
    events,
    payloads,
    rows,
    async tick() {
      tickFn();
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
    .map((event) => event.payload)
    .filter((payload) => typeof payload === 'object' && payload !== null);
}

describe('定时任务派活后等任务中心确认', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('任务中心不回确认时，假时钟走 2 分钟只派了一次', async () => {
    vi.setSystemTime(new Date('2026-11-19T00:10:00.000Z'));
    const harness = await makeHarness([baseRecord('ack-1')]);

    vi.setSystemTime(new Date('2026-11-19T00:10:00.000Z'));
    await harness.tick();
    expect(harness.payloads).toHaveLength(1);
    expect(harness.payloads[0]?.['taskId']).toBe(
      `sched-ack-1-${Date.parse('2026-11-19T00:10:00.000Z')}`,
    );
    // 派出即登记，等确认期间还没记账。
    expect(harness.rows.get('ack-1')?.lastRun).toBeNull();

    // 两分钟过去，每 30 秒一拍；旧行为会在这些拍上把同一件反复派出去。
    for (const at of ['00:10:30', '00:11:00', '00:11:30', '00:12:00']) {
      vi.setSystemTime(new Date(`2026-11-19T${at}.000Z`));
      await harness.tick();
      expect(harness.payloads).toHaveLength(1);
    }

    // 超时按计划时刻记成已派，并发了提醒。
    expect(harness.rows.get('ack-1')?.lastRun).toBe('2026-11-19T00:10:00.000Z');
    expect(noticesOf(harness).some((notice) => typeof notice['message'] === 'string')).toBe(true);
    harness.unload();
  });

  it('任务中心回一帧空清单也算超时：按计划时刻记账、不重派', async () => {
    vi.setSystemTime(new Date('2026-11-19T00:10:00.000Z'));
    const harness = await makeHarness([baseRecord('ack-2')]);

    await harness.tick();
    expect(harness.payloads).toHaveLength(1);

    // 没把派出去的任务带回状态，就等于没回确认。
    vi.setSystemTime(new Date('2026-11-19T00:10:20.000Z'));
    await harness.board([]);
    expect(harness.rows.get('ack-2')?.lastRun).toBe('2026-11-19T00:10:00.000Z');

    vi.setSystemTime(new Date('2026-11-19T00:12:00.000Z'));
    await harness.tick();
    expect(harness.payloads).toHaveLength(1);
    harness.unload();
  });

  it('补跑的 taskId 用计划时刻，不在派活当时的 now 上换新', async () => {
    vi.setSystemTime(new Date('2026-11-19T00:10:30.000Z'));
    const harness = await makeHarness([
      baseRecord('ack-3', {
        catchUp: 'latest',
        lastRun: '2026-11-19T00:00:00.000Z',
      }),
    ]);
    expect(harness.payloads).toHaveLength(0);

    // 任务清单第一帧触发启动补跑：墙上时钟 00:10:30，补的是 00:10:00 那一次。
    await harness.board([]);
    expect(harness.payloads).toHaveLength(1);
    expect(harness.payloads[0]?.['taskId']).toBe(
      `sched-ack-3-${Date.parse('2026-11-19T00:10:00.000Z')}`,
    );
    harness.unload();
  });

  it('补跑确认后下一拍不重派同一次', async () => {
    vi.setSystemTime(new Date('2026-11-19T00:10:30.000Z'));
    const harness = await makeHarness([
      baseRecord('ack-4', {
        catchUp: 'latest',
        lastRun: '2026-11-19T00:00:00.000Z',
      }),
    ]);
    expect(harness.payloads).toHaveLength(0);

    // 任务清单第一帧触发启动补跑：墙上时钟 00:10:30，补的是 00:10:00 那一次。
    await harness.board([]);
    expect(harness.payloads).toHaveLength(1);
    const plannedTaskId = String(harness.payloads[0]?.['taskId']);
    expect(plannedTaskId).toBe(`sched-ack-4-${Date.parse('2026-11-19T00:10:00.000Z')}`);

    // 确认补跑派出的这一件：按计划时刻记账。
    await harness.board([{ id: plannedTaskId, status: 'queued' }]);
    expect(harness.rows.get('ack-4')?.lastRun).toBe('2026-11-19T00:10:00.000Z');

    // 下一拍（补跑时排到的 00:10:45）不把 00:10:00 那一次再派一遍。
    vi.setSystemTime(new Date('2026-11-19T00:10:45.000Z'));
    await harness.tick();
    expect(harness.payloads).toHaveLength(1);
    harness.unload();
  });
});
