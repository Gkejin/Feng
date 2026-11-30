import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ScheduleRecord, SchedulesStore } from '../../packages/contracts/src/index';

const dispatchUrl = new URL('../../plugins/dispatch/server/index.mjs', import.meta.url).href;
const { default: applyDispatch } = (await import(dispatchUrl)) as {
  default: (ctx: unknown, resources: unknown) => Promise<unknown>;
};

const COMMAND_EVENT = 'dispatch/command';
const STATE_EVENT = 'dispatch/state';
const NOTICE_EVENT = 'dispatch/notice';
const STORE_SERVICE = 'dispatch:schedules-store';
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

async function makeHarness(store?: SchedulesStore): Promise<Harness> {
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
    'settings:service': { all: () => ({ values: {} as Record<string, unknown> }) },
  };
  if (store !== undefined) {
    ctx[STORE_SERVICE] = store;
  }
  let tick: () => void = () => undefined;
  const timer = {
    // 定时派活搬到递归 setTimeout 后，tick 改成跑当前挂着的调度节拍；每次重排都覆盖，最后一支总是最新的。
    setInterval: () => ({ dispose: () => undefined }),
    setTimeout: (callback: () => void) => {
      tick = callback;
      return { dispose: () => undefined };
    },
  };
  const resources = { dataDir: '/data/dispatch', pluginDir: '/plugins/dispatch', timer };

  await applyDispatch(ctx, resources);
  return {
    events,
    async command(op, payload = {}) {
      for (const handler of [...(listeners.get(COMMAND_EVENT) ?? [])]) {
        await handler({ op, ...payload });
      }
      // 插件的 ctx.on 回调内部是 void handleCommand(...)，等一个宏任务让状态事件落地。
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

describe('dispatch/server 调度指令', () => {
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

  it('成员忙时定时任务不记已跑，空闲后的下一轮继续派', async () => {
    const fake = makeStore();
    const harness = await makeHarness(fake.service);
    await harness.command('schedule-add', addPayload('busy'));
    await harness.emit('acp/state', {
      status: 'running',
      memberId: 'member-1',
      sessionId: 'busy-session',
    });
    vi.setSystemTime(new Date('2026-11-19T00:01:00.000Z'));
    await harness.tick();
    expect(fake.rows.get('busy')?.lastRun).toBeNull();
    await harness.emit('acp/state', {
      status: 'closed',
      memberId: 'member-1',
      sessionId: 'busy-session',
    });
    await harness.tick();
    const starts = harness.events.filter(
      (event) => event.event === 'acp/command' && event.payload['op'] === 'start',
    );
    expect(starts).toHaveLength(1);
    const queued = harness.events.find(
      (event) => event.event === 'task-board/command' && event.payload['op'] === 'queue',
    );
    await harness.emit('task-board/state', {
      pluginId: 'task-board',
      state: { tasks: [{ id: queued?.payload['taskId'], status: 'queued' }] },
    });
    expect(fake.rows.get('busy')?.lastRun).not.toBeNull();
  });

  it('额度异常先排队，报告恢复后自动派', async () => {
    const harness = await makeHarness(makeStore().service);
    await harness.emit('health/report', {
      report: { rows: [{ id: 'member-1', checks: [{ name: 'quota', status: '有问题' }] }] },
    });
    await harness.command('dispatch', {
      taskId: 'quota-task',
      memberId: 'member-1',
      text: '做一件只读检查',
    });
    expect(stateOf(harness)['deferredTaskIds']).toEqual(['quota-task']);
    expect(harness.events.some((event) => event.payload['kind'] === 'quota_blocked')).toBe(true);
    await harness.emit('health/report', {
      report: { rows: [{ id: 'member-1', checks: [{ name: 'quota', status: '正常' }] }] },
    });
    expect(stateOf(harness)['deferredTaskIds']).toEqual([]);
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
});
