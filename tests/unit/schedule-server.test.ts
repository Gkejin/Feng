import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ScheduleRecord, SchedulesStore } from '../../packages/contracts/src/index';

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

interface ScheduleView {
  id: string;
  cron: string;
  text: string;
  memberId: string;
  catchUp: string;
  paused: boolean;
  lastRun: string | null;
  anchorAt: string | null;
  nextRun: string | null;
}

interface Harness {
  events: HarnessEvent[];
  command(op: string, payload?: Record<string, unknown>): Promise<void>;
  emit(event: string, payload: Record<string, unknown>): Promise<void>;
  tick(): Promise<void>;
}

interface FakeStore {
  rows: Map<string, ScheduleRecord>;
  service: SchedulesStore;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function stringOf(value: unknown): string {
  return typeof value === 'string' ? value : '';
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

async function makeHarness(
  store?: SchedulesStore,
  dispatched: Record<string, unknown>[] = [],
): Promise<Harness> {
  const listeners = new Map<string, Listener[]>();
  const events: HarnessEvent[] = [];
  const ctx: Record<string, unknown> = {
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
      run();
      return () => undefined;
    },
    // 派活插件给的服务：这份用例只验证调度指令，派活一律当成功，顺手记下派活载荷。
    [DISPATCH_SERVICE]: {
      paused: () => false,
      dispatchScheduled: (payload: Record<string, unknown>) => {
        dispatched.push(payload);
        return Promise.resolve({ ok: true });
      },
    },
  };
  if (store !== undefined) {
    ctx[STORE_SERVICE] = store;
  }
  let tick: () => void = () => undefined;
  const timer = {
    setInterval: () => ({ dispose: () => undefined }),
    setTimeout: (callback: () => void) => {
      tick = callback;
      return { dispose: () => undefined };
    },
  };
  const resources = { dataDir: '/data/schedule', pluginDir: '/plugins/schedule', timer };

  await applySchedule(ctx, resources);
  return {
    events,
    async command(op, payload = {}) {
      for (const handler of [...(listeners.get(COMMAND_EVENT) ?? [])]) {
        await handler({ op, ...payload });
      }
      // 插件的 ctx.on 回调内部是 void handleScheduleCommand(...)，等一个宏任务让状态事件落地。
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
    },
    async emit(event, payload) {
      for (const handler of [...(listeners.get(event) ?? [])]) {
        await handler(payload);
      }
    },
    async tick() {
      tick();
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
    },
  };
}

function stateOf(harness: Harness): Record<string, unknown> {
  for (let index = harness.events.length - 1; index >= 0; index -= 1) {
    const event = harness.events[index];
    if (event?.event === STATE_EVENT) {
      const state = event.payload['state'];
      return isRecord(state) ? state : {};
    }
  }
  throw new Error('没有收到状态事件');
}

/** 按 requestId 找这次命令的回执状态：主动播报的状态没有 requestId，不会认错。 */
function replyStateOf(harness: Harness, requestId: string): Record<string, unknown> | null {
  for (let index = harness.events.length - 1; index >= 0; index -= 1) {
    const event = harness.events[index];
    if (event?.event !== STATE_EVENT || event.payload['requestId'] !== requestId) continue;
    const state = event.payload['state'];
    return isRecord(state) ? state : {};
  }
  return null;
}

function schedulesOf(harness: Harness): ScheduleView[] {
  const schedules = stateOf(harness)['schedules'];
  if (!Array.isArray(schedules)) {
    throw new Error('状态里没有 schedules');
  }
  return schedules.filter(isRecord).map((item) => ({
    id: stringOf(item['id']),
    cron: stringOf(item['cron']),
    text: stringOf(item['text']),
    memberId: stringOf(item['memberId']),
    catchUp: stringOf(item['catchUp']),
    paused: item['paused'] === true,
    lastRun: typeof item['lastRun'] === 'string' ? item['lastRun'] : null,
    anchorAt: typeof item['anchorAt'] === 'string' ? item['anchorAt'] : null,
    nextRun: typeof item['nextRun'] === 'string' ? item['nextRun'] : null,
  }));
}

function addPayload(id: string, cron = '*/1 * * * *') {
  return {
    id,
    cron,
    timezone: 'Asia/Shanghai',
    text: '检查队列',
    memberId: 'member-1',
    sessionMode: 'new',
    catchUp: 'latest',
    at: CREATED_AT,
  };
}

describe('schedule/server 调度指令', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(CREATED_AT));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('schedule-add 写进存档服务，重启插件后还在', async () => {
    const fake = makeStore();
    const first = await makeHarness(fake.service);

    await first.command('schedule-add', addPayload('daily'));

    expect([...fake.rows.keys()]).toEqual(['daily']);
    expect(schedulesOf(first).map((item) => item.id)).toEqual(['daily']);
    expect(schedulesOf(first)[0]?.nextRun).toBe('2026-11-19T00:01:00.000Z');

    const restarted = await makeHarness(fake.service);
    expect(schedulesOf(restarted).map((item) => item.id)).toEqual(['daily']);
    expect(schedulesOf(restarted)[0]?.nextRun).toBe('2026-11-19T00:01:00.000Z');
  });

  it('schedule-pause 后状态里的 paused 为真，并写进存档', async () => {
    const fake = makeStore();
    const harness = await makeHarness(fake.service);
    await harness.command('schedule-add', addPayload('pause-me'));

    await harness.command('schedule-pause', { id: 'pause-me' });

    expect(schedulesOf(harness).find((item) => item.id === 'pause-me')?.paused).toBe(true);
    expect(fake.rows.get('pause-me')?.paused).toBe(true);
  });

  it('schedule-remove 从存档服务删除，重启后不再出现', async () => {
    const fake = makeStore();
    const first = await makeHarness(fake.service);
    await first.command('schedule-add', addPayload('gone'));

    await first.command('schedule-remove', { id: 'gone' });

    expect(fake.rows.has('gone')).toBe(false);
    const restarted = await makeHarness(fake.service);
    expect(schedulesOf(restarted)).toEqual([]);
  });

  it('cron 写错时收到中文提示，插件仍可继续处理指令', async () => {
    const fake = makeStore();
    const harness = await makeHarness(fake.service);

    await harness.command('schedule-add', addPayload('bad', '0 9 *'));

    const notices = harness.events
      .filter((event) => event.event === NOTICE_EVENT)
      .map((event) => event.payload)
      .filter(isRecord);
    const error = notices.find((item) => item['kind'] === 'schedule_error');
    expect(stringOf(error?.['message'])).toContain('cron 表达式');

    await harness.command('schedule-list');
    expect(schedulesOf(harness)).toEqual([]);
    expect(fake.rows.size).toBe(0);
  });

  it('拿不到存档服务时插件照常启动，调度指令给中文提示', async () => {
    const harness = await makeHarness();

    expect(schedulesOf(harness)).toEqual([]);
    await harness.command('schedule-add', addPayload('offline'));

    const notices = harness.events
      .filter((event) => event.event === NOTICE_EVENT)
      .map((event) => event.payload)
      .filter(isRecord);
    expect(notices.some((item) => item['kind'] === 'schedule_storage')).toBe(true);
    expect(schedulesOf(harness)).toEqual([]);
  });

  it('存档写失败时回执带没成和原因，写成时回执照旧', async () => {
    const fake = makeStore();
    const failing: SchedulesStore = {
      list: fake.service.list,
      put: () => {
        throw new Error('存档写失败');
      },
      upsert: () => {
        throw new Error('存档写失败');
      },
      remove: fake.service.remove,
    };
    const failedHarness = await makeHarness(failing);
    await failedHarness.command('schedule-add', {
      ...addPayload('bad-write'),
      requestId: 'req-bad',
    });
    const failedState = replyStateOf(failedHarness, 'req-bad');
    expect(failedState?.['ok']).toBe(false);
    expect(stringOf(failedState?.['error'])).toContain('存档写失败');
    expect([...fake.rows.keys()]).toEqual([]);
    expect(schedulesOf(failedHarness)).toEqual([]);

    const okHarness = await makeHarness(fake.service);
    await okHarness.command('schedule-add', { ...addPayload('ok-write'), requestId: 'req-ok' });
    const okState = replyStateOf(okHarness, 'req-ok');
    expect(okState).not.toBeNull();
    expect(okState).not.toHaveProperty('ok');
    expect(okState).not.toHaveProperty('error');
    expect([...fake.rows.keys()]).toEqual(['ok-write']);
  });

  it('定时派活把条目的目标会话 resultSessionId 带进派活载荷，没带的照旧不带', async () => {
    const fake = makeStore();
    const dispatched: Record<string, unknown>[] = [];
    const harness = await makeHarness(fake.service, dispatched);
    await harness.command('schedule-add', {
      ...addPayload('with-target'),
      resultSessionId: 'conv-target-42',
    });
    await harness.command('schedule-add', addPayload('no-target'));

    // 两条都是每分钟一次：把时钟推过下一次到点，再走一拍派活。
    vi.setSystemTime(new Date(Date.parse(CREATED_AT) + 2 * 60_000));
    await harness.tick();

    expect(dispatched).toHaveLength(2);
    const targeted = dispatched.find((item) => stringOf(item['taskId']).includes('with-target'));
    const plain = dispatched.find((item) => stringOf(item['taskId']).includes('no-target'));
    expect(targeted?.['resultSessionId']).toBe('conv-target-42');
    expect(plain).toBeDefined();
    expect(plain).not.toHaveProperty('resultSessionId');
  });

  it('schedule-set-catchup 改完存档和状态里都是新档位', async () => {
    const fake = makeStore();
    const harness = await makeHarness(fake.service);
    await harness.command('schedule-add', addPayload('switch'));
    expect(fake.rows.get('switch')?.catchUp).toBe('latest');

    await harness.command('schedule-set-catchup', {
      id: 'switch',
      catchUp: 'skip',
      requestId: 'req-set',
    });

    expect(fake.rows.get('switch')?.catchUp).toBe('skip');
    expect(schedulesOf(harness).find((item) => item.id === 'switch')?.catchUp).toBe('skip');
    const reply = replyStateOf(harness, 'req-set');
    expect(reply).not.toHaveProperty('ok');
    expect(reply).not.toHaveProperty('error');
  });

  it('schedule-set-catchup 不认的档位回执带没成，存档和状态都不变', async () => {
    const fake = makeStore();
    const harness = await makeHarness(fake.service);
    await harness.command('schedule-add', addPayload('keep'));

    await harness.command('schedule-set-catchup', {
      id: 'keep',
      catchUp: 'every',
      requestId: 'req-bad',
    });

    const reply = replyStateOf(harness, 'req-bad');
    expect(reply?.['ok']).toBe(false);
    expect(stringOf(reply?.['error'])).toContain('catchUp 只认');
    expect(fake.rows.get('keep')?.catchUp).toBe('latest');
    expect(schedulesOf(harness).find((item) => item.id === 'keep')?.catchUp).toBe('latest');
  });
});
