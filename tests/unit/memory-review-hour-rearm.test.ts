// 覆盖：plugins/memory
/**
 * 改「每日复查时间」或复查开关后，记忆插件当场清掉旧定时器、照新值重排；卸载时退订、清干净。
 * 全程假时钟：把「现在」固定在某天凌晨 1 点，往后推时间看复查有没有在新钟点跑。
 */
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MEMORY_STORE_SERVICE, createMemoryStore, openStore } from '../../packages/store/src/index';
import { findSecrets, redact } from '../../packages/redact/index.mjs';

const migrationsDir = fileURLToPath(new URL('../../packages/store/migrations', import.meta.url));
const { default: applyMemoryPlugin } = (await import('../../plugins/memory/server/index.mjs')) as {
  default: (ctx: unknown, resources: unknown) => Promise<(() => Promise<void>) | undefined>;
};

type State = Record<string, unknown>;

const HOUR = 60 * 60 * 1000;

function makeMemory() {
  const dir = mkdtempSync(join(tmpdir(), 'memory-review-rearm-'));
  const store = openStore(join(dir, 'memory.db'), migrationsDir);
  return createMemoryStore(store, { redact, findSecrets });
}

/** 宿主定时器的形状：回 { dispose() }，记下还活着的个数，验收卸载有没有清干净。 */
function fakeTimers() {
  let live = 0;
  const wrap = (clear: () => void) => {
    live += 1;
    let done = false;
    return {
      dispose() {
        if (done) return;
        done = true;
        live -= 1;
        clear();
      },
    };
  };
  return {
    live: () => live,
    timer: {
      setTimeout(callback: () => void, ms: number) {
        let handle: { dispose(): void } | null = null;
        const id = setTimeout(() => {
          handle?.dispose();
          callback();
        }, ms);
        handle = wrap(() => clearTimeout(id));
        return handle;
      },
      setInterval(callback: () => void, ms: number) {
        const id = setInterval(callback, ms);
        return wrap(() => clearInterval(id));
      },
    },
  };
}

async function harness(values: Record<string, unknown>) {
  const states: State[] = [];
  const timers = fakeTimers();
  const settings = { all: () => ({ values }) };
  const dispose = await applyMemoryPlugin(
    {
      [MEMORY_STORE_SERVICE]: makeMemory(),
      'settings:service': settings,
      on: () => () => undefined,
      effect: (register: () => () => void) => register(),
      emit: (_type: string, payload: { state: State }) => states.push(payload.state),
    },
    { timer: timers.timer },
  );
  const reviews = () => states.filter((state) => state['op'] === 'reviewSessions').length;
  return { states, timers, dispose, reviews };
}

/** 把「现在」定在今天凌晨 1 点整（本地时间），不写死哪一天。 */
function pinOneAm() {
  vi.useFakeTimers();
  const start = new Date();
  start.setHours(1, 0, 0, 0);
  vi.setSystemTime(start);
}

afterEach(() => {
  vi.useRealTimers();
});

describe('改每日复查时间后当场重排复查定时器', () => {
  it('3 点改成 2 点：2 点就复查，不等到 3 点才发现对不上、拖到第二天', async () => {
    pinOneAm();
    const values: Record<string, unknown> = {
      'memory.reviewHour': 3,
      'memory.sessionReviewEnabled': true,
    };
    const { dispose, reviews } = await harness(values);
    try {
      // 开机一分钟那次补查先跑掉。
      await vi.advanceTimersByTimeAsync(61_000);
      const afterBoot = reviews();

      values['memory.reviewHour'] = 2;
      // 设置服务没有变更通知：轮询现读一次就发现改了。
      await vi.advanceTimersByTimeAsync(10_000);
      // 推到 2 点过一分钟：照新钟点复查了一次。
      await vi.advanceTimersByTimeAsync(HOUR);
      expect(reviews()).toBe(afterBoot + 1);
      // 再推到 3 点过：旧的 3 点定时器已经清掉，不会再跑一次。
      await vi.advanceTimersByTimeAsync(HOUR);
      expect(reviews()).toBe(afterBoot + 1);
    } finally {
      await dispose?.();
    }
  });

  it('关掉再打开复查开关：重排一次，之后照钟点复查', async () => {
    pinOneAm();
    const values: Record<string, unknown> = {
      'memory.reviewHour': 2,
      'memory.sessionReviewEnabled': true,
    };
    const { dispose, reviews } = await harness(values);
    try {
      await vi.advanceTimersByTimeAsync(61_000);
      const afterBoot = reviews();
      values['memory.sessionReviewEnabled'] = false;
      await vi.advanceTimersByTimeAsync(10_000);
      values['memory.sessionReviewEnabled'] = true;
      await vi.advanceTimersByTimeAsync(10_000);
      await vi.advanceTimersByTimeAsync(HOUR);
      expect(reviews()).toBe(afterBoot + 1);
    } finally {
      await dispose?.();
    }
  });

  it('设置服务有变更通知就订阅它，卸载时退订', async () => {
    pinOneAm();
    const values: Record<string, unknown> = {
      'memory.reviewHour': 3,
      'memory.sessionReviewEnabled': true,
    };
    const listeners = new Set<() => void>();
    const unsubscribe = vi.fn();
    const settings = {
      all: () => ({ values }),
      subscribe(listener: () => void) {
        listeners.add(listener);
        return () => {
          unsubscribe();
          listeners.delete(listener);
        };
      },
    };
    const timers = fakeTimers();
    const states: State[] = [];
    const dispose = await applyMemoryPlugin(
      {
        [MEMORY_STORE_SERVICE]: makeMemory(),
        'settings:service': settings,
        on: () => () => undefined,
        effect: (register: () => () => void) => register(),
        emit: (_type: string, payload: { state: State }) => states.push(payload.state),
      },
      { timer: timers.timer },
    );
    const reviews = () => states.filter((state) => state['op'] === 'reviewSessions').length;
    try {
      await vi.advanceTimersByTimeAsync(61_000);
      const afterBoot = reviews();
      values['memory.reviewHour'] = 2;
      for (const listener of listeners) listener();
      await vi.advanceTimersByTimeAsync(HOUR);
      expect(reviews()).toBe(afterBoot + 1);
    } finally {
      await dispose?.();
    }
    expect(unsubscribe).toHaveBeenCalledTimes(1);
    expect(listeners.size).toBe(0);
  });

  it('卸载后不留定时器：复查定时器和设置轮询都清掉，改设置也不再重排', async () => {
    pinOneAm();
    const values: Record<string, unknown> = {
      'memory.reviewHour': 3,
      'memory.sessionReviewEnabled': true,
    };
    const { dispose, timers, reviews } = await harness(values);
    expect(timers.live()).toBeGreaterThan(0);
    await dispose?.();
    expect(timers.live()).toBe(0);
    values['memory.reviewHour'] = 2;
    await vi.advanceTimersByTimeAsync(3 * HOUR);
    expect(reviews()).toBe(0);
    expect(timers.live()).toBe(0);
  });
});
