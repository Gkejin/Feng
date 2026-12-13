// 覆盖：派活插件名额快照给任务中心带额度重置时刻（dispatch/server/members-health.mjs）
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

type Handler = (payload: Record<string, unknown>) => void;
interface Capacity {
  id: string;
  limit: number;
  running: number;
  reason: string;
  resetAt?: number;
}
interface SnapshotService {
  memberCapacity: () => Capacity[];
}

const dispatchUrl = new URL('../../plugins/dispatch/server/index.mjs', import.meta.url).href;
const { default: applyDispatch } = (await import(dispatchUrl)) as {
  default: (ctx: unknown, resources: unknown) => Promise<unknown>;
};

const HOUR = 3_600_000;
const NOW = Date.now();
const SOON = NOW + 2 * HOUR;
const LATER = NOW + 5 * HOUR;
const PAST = NOW - HOUR;

function localMinute(at: number): string {
  const date = new Date(at);
  const two = (value: number) => String(value).padStart(2, '0');
  return `${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())} ${two(date.getHours())}:${two(date.getMinutes())}`;
}

const tempDirs: string[] = [];

interface Harness {
  quota: (
    windows?: Record<string, unknown>,
    members?: Record<string, unknown>,
    duty?: Record<string, boolean>,
  ) => void;
  health: (...rows: Record<string, unknown>[]) => void;
  quotaProblem: (check?: Record<string, unknown>) => Record<string, unknown>;
  window: (resetAt: number) => Record<string, unknown>;
  item: (id: string) => Capacity;
}

/** 起派活插件：名额从 dispatch/command 交进来，体检行从 health/report 交进来，收下提供的服务。 */
async function startHarness(): Promise<Harness> {
  const dataDir = mkdtempSync(join(tmpdir(), 'feng-capacity-'));
  tempDirs.push(dataDir);
  const listeners = new Map<string, Handler[]>();
  const provided: unknown[] = [];
  const ctx: Record<string, unknown> = {
    emit(event: string, payload: Record<string, unknown>) {
      for (const handler of [...(listeners.get(event) ?? [])]) handler(payload);
    },
    on(event: string, handler: Handler) {
      listeners.set(event, [...(listeners.get(event) ?? []), handler]);
      return () => undefined;
    },
    effect(fn: () => (() => void) | void) {
      fn();
      return () => undefined;
    },
    'settings:service': { all: () => ({ values: {} }) },
  };
  await applyDispatch(ctx, {
    dataDir,
    pluginDir: '/plugins/dispatch',
    timer: {
      setInterval: () => ({ dispose: () => undefined }),
      setTimeout: () => ({ dispose: () => undefined }),
      clearTimeout: () => undefined,
      clearInterval: () => undefined,
    },
    provide(name: string, service: unknown) {
      expect(name).toBe('service');
      provided.push(service);
      return () => undefined;
    },
  });
  const service = provided[0] as SnapshotService;
  const send = (event: string, payload: Record<string, unknown>) => {
    for (const handler of [...(listeners.get(event) ?? [])]) handler(payload);
  };
  return {
    quota(windows, members, duty) {
      send('dispatch/command', {
        op: 'memberQuota',
        quota: {
          members: members ?? {
            feng: { limit: 8, rest: null, windows },
            marvis: { limit: 2, rest: null },
          },
          duty: duty ?? {},
        },
      });
    },
    health(...rows) {
      send('health/report', { report: { rows } });
    },
    quotaProblem(check = {}) {
      return { id: 'feng', checks: [{ name: 'quota', status: '有问题', ...check }] };
    },
    window(resetAt) {
      return { resetAt, source: 'auto_error', observedAt: NOW };
    },
    item(id) {
      return service.memberCapacity().find((member) => member.id === id)!;
    },
  };
}

afterEach(() => {
  while (tempDirs.length > 0) rmSync(tempDirs.pop()!, { recursive: true, force: true });
});

describe('派活名额快照带额度重置时刻', () => {
  it('额度用完且知道重置时刻时带 resetAt，取额度窗口和体检行里最早的那个', async () => {
    const h = await startHarness();
    h.quota({ five_hour: h.window(LATER), weekly: h.window(SOON) });
    h.health(h.quotaProblem({ resetAt: LATER + HOUR }));
    expect(h.item('feng')).toMatchObject({ id: 'feng', reason: 'quota', resetAt: SOON });
  });

  it('体检行的说明文字写出重置时刻也认', async () => {
    const h = await startHarness();
    h.quota();
    const textAt = Date.parse(localMinute(SOON));
    h.health(h.quotaProblem({ detail: `额度用完，${localMinute(SOON)} 重置` }));
    expect(h.item('feng')).toMatchObject({ reason: 'quota', resetAt: textAt });
  });

  it('额度用完但不知道重置时刻时不带 resetAt', async () => {
    const h = await startHarness();
    h.quota();
    h.health(h.quotaProblem());
    expect(h.item('feng')).toEqual({ id: 'feng', limit: 8, running: 0, reason: 'quota' });
  });

  it('重置时刻已经过了：额度挡自动解除，reason 为空、不带 resetAt', async () => {
    const h = await startHarness();
    h.quota({ five_hour: h.window(PAST), weekly: h.window(PAST) });
    h.health(h.quotaProblem({ resetAt: PAST }));
    expect(h.item('feng')).toEqual({ id: 'feng', limit: 8, running: 0, reason: '' });
  });

  it('休息和不在岗的成员即使有额度窗口也不带 resetAt', async () => {
    const h = await startHarness();
    h.quota(
      undefined,
      {
        feng: {
          limit: 8,
          rest: { first: localMinute(NOW - 10 * 60_000), everyMinutes: 1440, restMinutes: 60 },
          windows: { five_hour: h.window(SOON) },
        },
        marvis: { limit: 2, rest: null, windows: { weekly: h.window(SOON) } },
      },
      { marvis: false },
    );
    expect(h.item('feng')).toMatchObject({ reason: 'rest' });
    expect(h.item('feng')).not.toHaveProperty('resetAt');
    expect(h.item('marvis')).toMatchObject({ reason: 'offDuty' });
    expect(h.item('marvis')).not.toHaveProperty('resetAt');
  });
});
