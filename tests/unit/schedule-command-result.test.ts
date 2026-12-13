import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ScheduleRecord } from '../../packages/contracts/src/index';

const scheduleUrl = new URL('../../plugins/schedule/server/index.mjs', import.meta.url).href;
const { default: applySchedule } = (await import(scheduleUrl)) as {
  default: (ctx: unknown, resources: unknown) => Promise<unknown>;
};

const COMMAND_EVENT = 'schedule/command';
const STATE_EVENT = 'schedule/state';
const NOTICE_EVENT = 'schedule/notice';
const STORE_SERVICE = 'dispatch:schedules-store';
const DISPATCH_SERVICE = 'dispatch:service';
const CREATED_AT = '2026-11-19T00:00:00.000Z';

type Listener = (payload: Record<string, unknown>) => void | Promise<void>;

interface HarnessEvent {
  event: string;
  payload: Record<string, unknown>;
}

interface StoreOptions {
  readonly noStore?: boolean;
  readonly noPut?: boolean;
  readonly noRemove?: boolean;
  readonly failPut?: boolean;
  readonly failRemove?: boolean;
}

interface Harness {
  readonly events: readonly HarnessEvent[];
  readonly rows: Map<string, ScheduleRecord>;
  command(payload: Record<string, unknown>): Promise<void>;
}

function baseRecord(id: string): ScheduleRecord {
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
    createdAt: CREATED_AT,
    lastRun: null,
    resumedAt: null,
    anchorAt: null,
  };
}

function addPayload(id: string): Record<string, unknown> {
  return {
    id,
    cron: '*/1 * * * *',
    timezone: 'UTC',
    text: '检查队列',
    memberId: 'member-1',
    sessionMode: 'new',
    catchUp: 'skip',
    at: CREATED_AT,
  };
}

async function makeHarness(
  seed: readonly ScheduleRecord[],
  options: StoreOptions = {},
): Promise<Harness> {
  const rows = new Map<string, ScheduleRecord>(seed.map((record) => [record.id, { ...record }]));
  const listeners = new Map<string, Listener[]>();
  const events: HarnessEvent[] = [];
  const put = (record: ScheduleRecord): void => {
    if (options.failPut === true) throw new Error('存档写失败');
    rows.set(record.id, { ...record });
  };
  const remove = (id: string): boolean => {
    if (options.failRemove === true) throw new Error('存档删除失败');
    return rows.delete(id);
  };
  const store: Record<string, unknown> = {
    list: () => [...rows.values()].map((record) => ({ ...record })),
    ...(options.noPut === true ? {} : { put, upsert: put }),
    ...(options.noRemove === true ? {} : { remove }),
  };
  const ctx: Record<string, unknown> = {
    emit(event: string, payload: Record<string, unknown>) {
      events.push({ event, payload });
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
      return run();
    },
    [STORE_SERVICE]: options.noStore === true ? null : store,
    [DISPATCH_SERVICE]: {
      paused: () => false,
      dispatchScheduled: () => Promise.resolve({ ok: true }),
    },
  };
  const timer = {
    setInterval: () => ({ dispose: () => undefined }),
    setTimeout: () => ({ dispose: () => undefined }),
  };
  await applySchedule(ctx, { timer });
  return {
    events,
    rows,
    async command(payload) {
      for (const handler of [...(listeners.get(COMMAND_EVENT) ?? [])]) {
        await handler(payload);
      }
      for (let index = 0; index < 8; index += 1) await Promise.resolve();
    },
  };
}

/** 按 requestId 找这次命令的回执状态：主动播报的状态没有 requestId，不会认错。 */
function replyStateOf(
  events: readonly HarnessEvent[],
  requestId: string,
): Record<string, unknown> | null {
  for (let index = events.length - 1; index >= 0; index -= 1) {
    const event = events[index];
    if (event?.event !== STATE_EVENT || event.payload['requestId'] !== requestId) continue;
    const state = event.payload['state'];
    return typeof state === 'object' && state !== null ? (state as Record<string, unknown>) : {};
  }
  return null;
}

/** 最近一条状态里内存表的条目 id：存档没写进去时这里应当还是空的。 */
function memoryIds(events: readonly HarnessEvent[]): string[] {
  for (let index = events.length - 1; index >= 0; index -= 1) {
    const event = events[index];
    if (event?.event !== STATE_EVENT) continue;
    const state = event.payload['state'];
    if (typeof state !== 'object' || state === null) continue;
    const schedules = (state as Record<string, unknown>)['schedules'];
    if (!Array.isArray(schedules)) continue;
    return schedules
      .filter((item): item is Record<string, unknown> => typeof item === 'object' && item !== null)
      .map((item) => {
        const id = item['id'];
        return typeof id === 'string' ? id : '';
      });
  }
  return [];
}

function noticeMessages(events: readonly HarnessEvent[]): string[] {
  return events
    .filter((event) => event.event === NOTICE_EVENT)
    .map((event) => {
      const message = event.payload['message'];
      return typeof message === 'string' ? message : '';
    });
}

function errorOf(reply: Record<string, unknown> | null): string {
  const error = reply?.['error'];
  return typeof error === 'string' ? error : '';
}

describe('定时任务命令回执：没成随这次命令带回去', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(CREATED_AT));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('schedule-add 存档写入抛错：回执带没成和原因，内存与存档都不变，全局提示照旧', async () => {
    const harness = await makeHarness([], { failPut: true });

    await harness.command({ op: 'schedule-add', ...addPayload('add-fail'), requestId: 'req-add' });

    const reply = replyStateOf(harness.events, 'req-add');
    expect(reply?.['ok']).toBe(false);
    expect(errorOf(reply)).toContain('存档写失败');
    expect(harness.rows.size).toBe(0);
    expect(memoryIds(harness.events)).toEqual([]);
    expect(noticeMessages(harness.events).some((text) => text.includes('调度存档写入失败'))).toBe(
      true,
    );
  });

  it('schedule-pause 条目找不到：回执带没成和原因', async () => {
    const harness = await makeHarness([baseRecord('kept')]);

    await harness.command({ op: 'schedule-pause', id: 'missing', requestId: 'req-pause' });

    const reply = replyStateOf(harness.events, 'req-pause');
    expect(reply?.['ok']).toBe(false);
    expect(errorOf(reply)).toContain('找不到调度条目');
  });

  it('schedule-resume 存档没有写入功能：回执带没成和原因', async () => {
    const harness = await makeHarness([baseRecord('kept')], { noPut: true });

    await harness.command({ op: 'schedule-resume', id: 'kept', requestId: 'req-resume' });

    const reply = replyStateOf(harness.events, 'req-resume');
    expect(reply?.['ok']).toBe(false);
    expect(errorOf(reply)).toContain('不能写入');
  });

  it('schedule-remove 存档删除抛错：回执带没成和原因，条目还在', async () => {
    const harness = await makeHarness([baseRecord('gone')], { failRemove: true });

    await harness.command({ op: 'schedule-remove', id: 'gone', requestId: 'req-remove' });

    const reply = replyStateOf(harness.events, 'req-remove');
    expect(reply?.['ok']).toBe(false);
    expect(errorOf(reply)).toContain('存档删除失败');
    expect(harness.rows.has('gone')).toBe(true);
    expect(memoryIds(harness.events)).toEqual(['gone']);
  });

  it('schedule-remove 找不到条目：回执带没成和原因', async () => {
    const harness = await makeHarness([baseRecord('kept')]);

    await harness.command({ op: 'schedule-remove', id: 'missing', requestId: 'req-remove-miss' });

    const reply = replyStateOf(harness.events, 'req-remove-miss');
    expect(reply?.['ok']).toBe(false);
    expect(errorOf(reply)).toContain('找不到调度条目');
  });

  it('schedule-remove 存档没有删除功能：回执带没成和原因', async () => {
    const harness = await makeHarness([baseRecord('kept')], { noRemove: true });

    await harness.command({ op: 'schedule-remove', id: 'kept', requestId: 'req-remove-no' });

    const reply = replyStateOf(harness.events, 'req-remove-no');
    expect(reply?.['ok']).toBe(false);
    expect(errorOf(reply)).toContain('不能删除');
  });

  it('没有存档服务：回执带没成和原因', async () => {
    const harness = await makeHarness([], { noStore: true });

    await harness.command({
      op: 'schedule-add',
      ...addPayload('offline'),
      requestId: 'req-offline',
    });

    const reply = replyStateOf(harness.events, 'req-offline');
    expect(reply?.['ok']).toBe(false);
    expect(errorOf(reply)).toContain('存档服务不可用');
  });

  it('写成了：回执照旧不带 ok 和 error，条目照常落盘', async () => {
    const harness = await makeHarness([]);

    await harness.command({ op: 'schedule-add', ...addPayload('ok-entry'), requestId: 'req-ok' });

    const reply = replyStateOf(harness.events, 'req-ok');
    expect(reply).not.toBeNull();
    expect(reply).not.toHaveProperty('ok');
    expect(reply).not.toHaveProperty('error');
    expect(harness.rows.has('ok-entry')).toBe(true);
    expect(memoryIds(harness.events)).toEqual(['ok-entry']);
  });
});
