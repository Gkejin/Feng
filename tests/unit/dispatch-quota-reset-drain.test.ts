// 覆盖：派活插件体检额度重置到点自动补派排队件（dispatch/server/members-health.mjs）
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const dispatchUrl = new URL('../../plugins/dispatch/server/index.mjs', import.meta.url).href;
const { default: applyDispatch } = (await import(dispatchUrl)) as {
  default: (ctx: unknown, resources: unknown) => Promise<unknown>;
};

type Rpc = Record<string, unknown>;
type Listener = (payload: Rpc) => void | Promise<void>;
interface Capacity {
  id: string;
  reason: string;
  resetAt?: number;
}
interface SnapshotService {
  memberCapacity: () => Capacity[];
}

const BASE = new Date(2026, 11, 11, 12, 0, 0).getTime();
const RESET_AT = BASE + 120_000;

const tempDirs: string[] = [];

/** 微任务冲干净：派活链路全是 Promise，没有宏任务。 */
const flush = async () => {
  for (let i = 0; i < 10; i += 1) await Promise.resolve();
};

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(BASE);
});

afterEach(() => {
  vi.useRealTimers();
  while (tempDirs.length > 0) rmSync(tempDirs.pop()!, { recursive: true, force: true });
});

/** 起一份最小派活外壳：体检行从 health/report 进，提供名额快照服务，队列从 dispatch/state 读。 */
async function makeHarness(options: { magpieUp?: () => boolean } = {}) {
  const listeners = new Map<string, Listener[]>();
  const events: { event: string; payload: Rpc }[] = [];
  const provided: unknown[] = [];
  const magpieUp = options.magpieUp;
  let probeCalls = 0;
  const ctx: Rpc = {
    emit(event: string, payload: Rpc): void {
      events.push({ event, payload });
      for (const handler of [...(listeners.get(event) ?? [])]) void handler(payload);
    },
    on(event: string, handler: Listener): () => void {
      const current = [...(listeners.get(event) ?? []), handler];
      listeners.set(event, current);
      return () =>
        listeners.set(
          event,
          current.filter((item) => item !== handler),
        );
    },
    effect(run: () => (() => void) | void): () => void {
      run();
      return () => undefined;
    },
    fs: () => ({
      exists: () => true,
      readText: (path: string) =>
        String(path).includes('设置.json') && magpieUp !== undefined
          ? JSON.stringify({ 模型: { 地址: 'http://127.0.0.1:3425' } })
          : '',
    }),
    'settings:service': { all: () => ({ values: {} }) },
    'dispatch-rules:service': {
      plan: () => ({
        memberId: 'feng',
        model: '',
        effort: '',
        allowSameVendorSubSessions: false,
        queued: false,
        ruleId: 'unit',
        reasons: [],
      }),
    },
  };
  const dataDir = mkdtempSync(join(tmpdir(), 'feng-quota-reset-'));
  tempDirs.push(dataDir);
  const resources = {
    dataDir,
    pluginDir: '/plugins/dispatch',
    timer: {
      setInterval: () => ({ dispose: () => undefined }),
      setTimeout: () => ({ dispose: () => undefined }),
      clearTimeout: () => undefined,
    },
    ...(magpieUp === undefined
      ? {}
      : {
          magpieProbe: () => {
            probeCalls += 1;
            return Promise.resolve(magpieUp?.() === true);
          },
        }),
    provide(name: string, service: unknown) {
      expect(name).toBe('service');
      provided.push(service);
      return () => undefined;
    },
  };
  await applyDispatch(ctx, resources);

  const send = async (event: string, payload: Rpc) => {
    for (const handler of [...(listeners.get(event) ?? [])]) await handler(payload);
    await flush();
  };
  const lastState = (): Rpc => {
    const state = events.filter((item) => item.event === 'dispatch/state').at(-1)?.payload['state'];
    return state !== null && typeof state === 'object' ? (state as Rpc) : {};
  };
  const service = provided[0] as SnapshotService;

  return {
    /** 这一轮探了 Magpie 几次。 */
    probeCount: () => probeCalls,
    /** 体检报 feng 的额度；resetAt 省略就是不带重置时刻，status 可改成「正常」。 */
    async health(resetAt?: number, status = '有问题') {
      await send('health/report', {
        report: {
          rows: [
            {
              id: 'feng',
              checks: [{ name: 'quota', status, ...(resetAt === undefined ? {} : { resetAt }) }],
            },
          ],
        },
      });
    },
    /** 点名派一件给 feng；额度挡人时它落进待派队列。 */
    async dispatch(taskId: string) {
      await send('dispatch/command', {
        op: 'dispatch',
        taskId,
        sessionId: `m9-${taskId}`,
        memberId: 'feng',
        title: `任务 ${taskId}`,
        text: `把 ${taskId} 改好`,
      });
    },
    /** 待派队列里的任务编号。 */
    queued(): string[] {
      const ids = lastState()['deferredTaskIds'];
      return Array.isArray(ids) ? ids.filter((id): id is string => typeof id === 'string') : [];
    },
    /** 起过会话的编号：自动补派成功的可见结果。 */
    started(): string[] {
      return events
        .filter((item) => item.event === 'acp/command' && item.payload['op'] === 'start')
        .map((item) => String(item.payload['sessionId']));
    },
    capacity(): Capacity | undefined {
      return service.memberCapacity().find((item) => item.id === 'feng');
    },
  };
}

describe('体检额度重置到点自动补派排队件', () => {
  it('带重置时刻：过点加一分钟自动补派，队列清空，名额快照不再报额度', async () => {
    const h = await makeHarness();
    await h.health(RESET_AT);
    expect(h.capacity()).toMatchObject({ reason: 'quota', resetAt: RESET_AT });

    await h.dispatch('reset-1');
    expect(h.queued()).toEqual(['reset-1']);
    expect(h.started()).toEqual([]);

    await vi.advanceTimersByTimeAsync(RESET_AT + 61_000 - BASE);
    await flush();

    expect(h.started()).toEqual(['m9-reset-1']);
    expect(h.queued()).toEqual([]);
    expect(h.capacity()?.reason).not.toBe('quota');
  });

  it('没带重置时刻：时钟走很远也不自动补派，仍挡人', async () => {
    const h = await makeHarness();
    await h.health();
    await h.dispatch('no-reset');
    expect(h.queued()).toEqual(['no-reset']);

    await vi.advanceTimersByTimeAsync(2 * 24 * 60 * 60 * 1000);
    await flush();

    expect(h.started()).toEqual([]);
    expect(h.queued()).toEqual(['no-reset']);
    expect(h.capacity()?.reason).toBe('quota');
  });

  it('新体检报告说额度好了：当场补派，不用等重置时刻', async () => {
    const h = await makeHarness();
    await h.health(RESET_AT);
    await h.dispatch('new-report');
    expect(h.queued()).toEqual(['new-report']);

    await h.health(undefined, '正常');
    await flush();

    expect(h.started()).toEqual(['m9-new-report']);
    expect(h.queued()).toEqual([]);
    expect(h.capacity()?.reason).not.toBe('quota');
  });
});

describe('Magpie 连不上挡下的件每分钟再探一次', () => {
  it('探活连不上先排队，改成连得上后走 60 秒自动补派、队列清空', async () => {
    let up = false;
    const h = await makeHarness({ magpieUp: () => up });

    await h.dispatch('magpie-1');
    expect(h.queued()).toEqual(['magpie-1']);
    expect(h.started()).toEqual([]);
    expect(h.probeCount()).toBeGreaterThan(0);

    up = true;
    await vi.advanceTimersByTimeAsync(60_000);
    await flush();

    expect(h.started()).toEqual(['m9-magpie-1']);
    expect(h.queued()).toEqual([]);
  });

  it('多件都因 Magpie 连不上排队时，连上后按原顺序补派', async () => {
    let up = false;
    const h = await makeHarness({ magpieUp: () => up });

    await h.dispatch('magpie-a');
    await h.dispatch('magpie-b');
    expect(h.queued()).toEqual(['magpie-a', 'magpie-b']);
    expect(h.started()).toEqual([]);

    up = true;
    await vi.advanceTimersByTimeAsync(60_000);
    await flush();

    expect(h.started()).toEqual(['m9-magpie-a', 'm9-magpie-b']);
    expect(h.queued()).toEqual([]);
  });

  it('队里只有额度挡的件时，不走 Magpie 补派定时器、不探 Magpie', async () => {
    const h = await makeHarness({ magpieUp: () => true });

    await h.health();
    await h.dispatch('quota-only');
    expect(h.queued()).toEqual(['quota-only']);
    expect(h.probeCount()).toBe(0);

    await vi.advanceTimersByTimeAsync(3 * 60_000);
    await flush();

    expect(h.probeCount()).toBe(0);
    expect(h.started()).toEqual([]);
    expect(h.queued()).toEqual(['quota-only']);
  });
});
