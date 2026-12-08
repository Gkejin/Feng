import { execPath } from 'node:process';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const modulePath = String('../../plugins/session-cleanup/server/index.mjs');
const {
  AUTO_CLEANUP_FIRST_DELAY_MS,
  AUTO_CLEANUP_INTERVAL_MS,
  SESSION_CLEANUP_COMMAND_EVENT,
  SESSION_CLEANUP_STATE_EVENT,
  SESSION_CLEANUP_AUTO_CLEANED_EVENT,
  default: applySessionCleanup,
} = (await import(modulePath)) as unknown as {
  AUTO_CLEANUP_FIRST_DELAY_MS: number;
  AUTO_CLEANUP_INTERVAL_MS: number;
  SESSION_CLEANUP_COMMAND_EVENT: string;
  SESSION_CLEANUP_STATE_EVENT: string;
  SESSION_CLEANUP_AUTO_CLEANED_EVENT: string;
  default: (ctx: unknown, resources: unknown, deps: { executor: unknown }) => Promise<void> | void;
};

type Listener = (payload: Record<string, unknown>) => unknown;
type Dispose = () => unknown;
interface Call {
  program: string;
  args: string[];
  timeoutMs: number;
}
interface Harness {
  calls: Call[];
  states: Record<string, unknown>[];
  notifications: Record<string, unknown>[];
  dispatch(payload: Record<string, unknown>): Promise<Record<string, unknown> | undefined>;
  unload(): void;
}
const SCRIPT = 'D:/临时/清理辅助蜂群会话.cjs';
const DATA_DIR = 'D:/临时/风数据/session-cleanup';
const HOUR_MS = 60 * 60 * 1000;
const MINUTE_MS = 60 * 1000;

function planLine(): string {
  return JSON.stringify({
    家名: '风',
    会话编号: 's-1',
    状态: '可清理',
    动作: 'delete',
    原因: '',
    路径: ['C:/临时/s-1.jsonl'],
  });
}

function makeHarness(
  options: {
    fsThrows?: boolean;
    executor?: (
      program: string,
      args: readonly string[],
      o: { timeoutMs: number },
    ) => Promise<{ stdout: string; stderr: string; exitCode: number; timedOut: boolean }>;
  } = {},
): Harness {
  const states: Record<string, unknown>[] = [];
  const notifications: Record<string, unknown>[] = [];
  const calls: Call[] = [];
  const disposers: Dispose[] = [];
  const listeners = new Map<string, Set<Listener>>();
  const ctx: Record<string, unknown> = {
    fs() {
      if (options.fsThrows === true) throw new Error('fs 用不了');
      return {
        exists: () => Promise.resolve(false),
        readText: () => Promise.resolve(JSON.stringify({ script: SCRIPT })),
      };
    },
    on(event: string, listener: Listener) {
      const set = listeners.get(event) ?? new Set();
      set.add(listener);
      listeners.set(event, set);
      return () => {
        set.delete(listener);
      };
    },
    emit(event: string, payload: Record<string, unknown>) {
      if (event === SESSION_CLEANUP_STATE_EVENT) states.push(payload);
      if (event === SESSION_CLEANUP_AUTO_CLEANED_EVENT) notifications.push(payload);
    },
    effect(cb: () => Dispose | void) {
      const stop = cb();
      if (typeof stop === 'function') disposers.push(stop);
      return () => undefined;
    },
    'member-feng:service': {
      deleteSessions: () => Promise.resolve([{ id: 's-1', ok: true, error: '' }]),
    },
  };
  const executor = (
    program: string,
    args: readonly string[],
    execOptions: { timeoutMs: number },
  ) => {
    calls.push({ program, args: [...args], timeoutMs: execOptions.timeoutMs });
    if (options.executor) return options.executor(program, args, execOptions);
    return Promise.resolve({
      stdout: args.includes('--plan') ? planLine() : '',
      stderr: '',
      exitCode: 0,
      timedOut: false,
    });
  };
  void applySessionCleanup(ctx, { dataDir: DATA_DIR }, { executor });
  return {
    calls,
    states,
    notifications,
    async dispatch(payload) {
      await Promise.all(
        [...(listeners.get(SESSION_CLEANUP_COMMAND_EVENT) ?? [])].map((l) => l(payload)),
      );
      return states.at(-1);
    },
    unload() {
      for (const dispose of [...disposers].reverse()) void dispose();
    },
  };
}

async function advance(ms: number): Promise<void> {
  await vi.advanceTimersByTimeAsync(ms);
  for (let i = 0; i < 5; i += 1) await Promise.resolve();
}
const PLAN_CALL = { program: execPath, args: [SCRIPT, '--plan', '--json'], timeoutMs: 30_000 };
const FORGET_CALL = { program: execPath, args: [SCRIPT, '--forget', 's-1'], timeoutMs: 30_000 };

describe('辅助蜂群会话清理插件：每天自动清一次', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('装好 10 分钟内不动，到第 10 分钟跑一次真删的 cleanAll', async () => {
    const harness = makeHarness();
    expect(AUTO_CLEANUP_FIRST_DELAY_MS).toBe(10 * MINUTE_MS);
    expect(AUTO_CLEANUP_INTERVAL_MS).toBe(24 * HOUR_MS);
    expect(harness.calls).toEqual([]);
    await advance(9 * MINUTE_MS);
    expect(harness.calls).toEqual([]);
    await advance(MINUTE_MS);
    expect(harness.calls).toEqual([PLAN_CALL, FORGET_CALL]);
    expect(harness.states.at(-1)).toMatchObject({
      type: SESSION_CLEANUP_STATE_EVENT,
      op: 'cleanAll',
      ok: true,
      confirmed: true,
      message: '已清理 1 个会话',
    });
  });

  it('第一次之后每 24 小时一次，两个节拍不叠', async () => {
    const harness = makeHarness();
    await advance(10 * MINUTE_MS);
    expect(harness.calls).toHaveLength(2);
    await advance(24 * HOUR_MS - MINUTE_MS);
    expect(harness.calls).toHaveLength(2);
    await advance(MINUTE_MS);
    expect(harness.calls).toHaveLength(4);
    await advance(24 * HOUR_MS);
    expect(harness.calls).toHaveLength(6);
  });

  it('卸载后第一次还没到点就不再跑，推进两天也没有调用', async () => {
    const harness = makeHarness();
    await advance(9 * MINUTE_MS);
    harness.unload();
    await advance(48 * HOUR_MS);
    expect(harness.calls).toEqual([]);
    expect(harness.states).toEqual([]);
  });

  it('卸载后已经跑过的那一轮不再重复，再推进 48 小时不新增调用', async () => {
    const harness = makeHarness();
    await advance(10 * MINUTE_MS);
    expect(harness.calls).toHaveLength(2);
    harness.unload();
    await advance(48 * HOUR_MS);
    expect(harness.calls).toHaveLength(2);
    expect(harness.states).toHaveLength(1);
  });

  it('自动清理跑挂了不发散：只留一条失败状态事件，不往外抛', async () => {
    const harness = makeHarness({ fsThrows: true });
    await advance(10 * MINUTE_MS);
    expect(harness.calls).toEqual([]);
    expect(harness.states).toHaveLength(1);
    expect(harness.states[0]).toMatchObject({
      type: SESSION_CLEANUP_STATE_EVENT,
      op: 'cleanAll',
      ok: false,
      message: '每天自动清理没能跑完（原因：fs 用不了）',
    });
  });

  it('并发发两次 cleanAll：自动和手动共走一条队列，执行器串行跑不重叠', async () => {
    let active = 0;
    let maxActive = 0;
    const gates: (() => void)[] = [];
    const harness = makeHarness({
      executor: (_program: string, args: readonly string[]) => {
        if (args.includes('--forget'))
          return Promise.resolve({ stdout: '', stderr: '', exitCode: 0, timedOut: false });
        active += 1;
        maxActive = Math.max(maxActive, active);
        return new Promise((resolve) => {
          gates.push(() => {
            active -= 1;
            resolve({ stdout: planLine(), stderr: '', exitCode: 0, timedOut: false });
          });
        });
      },
    });
    const flush = async () => {
      for (let i = 0; i < 30; i += 1) await Promise.resolve();
    };
    const first = harness.dispatch({ op: 'cleanAll', confirm: true });
    const second = harness.dispatch({ op: 'cleanAll', confirm: true });
    await flush();
    expect(harness.calls).toHaveLength(1);
    expect(gates).toHaveLength(1);
    expect(maxActive).toBe(1);
    gates.shift()?.();
    await flush();
    expect(gates).toHaveLength(1);
    gates.shift()?.();
    await Promise.all([first, second]);
    expect(maxActive).toBe(1);
    expect(harness.states.filter((state) => state['op'] === 'cleanAll')).toHaveLength(2);
  });

  it('自动清理真删掉会话时发一条摘要通知，含 deletedCount、members、summary、at', async () => {
    const harness = makeHarness();
    await advance(10 * MINUTE_MS);
    expect(harness.states.at(-1)).toMatchObject({
      type: SESSION_CLEANUP_STATE_EVENT,
      op: 'cleanAll',
      ok: true,
      confirmed: true,
      message: '已清理 1 个会话',
    });
    expect(harness.notifications).toHaveLength(1);
    const notice = harness.notifications[0]!;
    expect(notice).toMatchObject({
      type: SESSION_CLEANUP_AUTO_CLEANED_EVENT,
      pluginId: 'session-cleanup',
      deletedCount: 1,
      members: ['风'],
    });
    expect(String(notice['summary'])).toContain('1');
    expect(Number.isNaN(Date.parse(String(notice['at'])))).toBe(false);
  });

  it('自动清理一条都删不动时不发多余通知', async () => {
    const harness = makeHarness({
      executor: () => Promise.resolve({ stdout: '', stderr: '', exitCode: 0, timedOut: false }),
    });
    await advance(10 * MINUTE_MS);
    expect(harness.notifications).toEqual([]);
  });
});
