import { execPath } from 'node:process';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const sessionCleanupModulePath = String('../../plugins/session-cleanup/server/index.mjs');
const {
  AUTO_CLEANUP_FIRST_DELAY_MS,
  AUTO_CLEANUP_INTERVAL_MS,
  SESSION_CLEANUP_COMMAND_EVENT,
  SESSION_CLEANUP_STATE_EVENT,
  default: applySessionCleanup,
} = (await import(sessionCleanupModulePath)) as unknown as {
  AUTO_CLEANUP_FIRST_DELAY_MS: number;
  AUTO_CLEANUP_INTERVAL_MS: number;
  SESSION_CLEANUP_COMMAND_EVENT: string;
  SESSION_CLEANUP_STATE_EVENT: string;
  default: (
    ctx: TimerContext,
    resources: { dataDir: string },
    dependencies: { executor: TimerExecutor },
  ) => Promise<void> | void;
};

type Listener = (payload: Record<string, unknown>) => unknown;
type Dispose = () => unknown;

interface ExecutorCall {
  program: string;
  args: string[];
  timeoutMs: number;
}

type TimerExecutor = (
  program: string,
  args: readonly string[],
  options: { timeoutMs: number },
) => Promise<{ stdout: string; stderr: string; exitCode: number; timedOut: boolean }>;

interface TimerContext {
  fs(): {
    exists(path: string): Promise<boolean>;
    readText(path: string): Promise<string>;
  };
  on(event: string, listener: Listener): Dispose;
  emit(event: string, payload: Record<string, unknown>): void;
  effect(callback: () => Dispose | void, label?: string): Dispose;
}

interface Harness {
  calls: ExecutorCall[];
  states: Record<string, unknown>[];
  dispatch(payload: Record<string, unknown>): Promise<Record<string, unknown> | undefined>;
  unload(): void;
}

const SCRIPT = 'D:/临时/清理辅助蜂群会话.cjs';
const DATA_DIR = 'D:/临时/风数据/session-cleanup';
const HOUR_MS = 60 * 60 * 1000;
const MINUTE_MS = 60 * 1000;

function planLine(id: string): string {
  return JSON.stringify({
    家名: 'codebuddy',
    会话编号: id,
    状态: '可清理',
    动作: 'delete',
    原因: '',
    路径: ['C:/临时/会话.jsonl'],
  });
}

function makeHarness(options: { fsThrows?: boolean; executor?: TimerExecutor } = {}): Harness {
  const states: Record<string, unknown>[] = [];
  const calls: ExecutorCall[] = [];
  const disposers: Dispose[] = [];
  const listeners = new Map<string, Set<Listener>>();
  const ctx: TimerContext = {
    fs() {
      // fsThrows 模拟宿主能力出岔子：读设置这一路直接抛，验证自动清理只记一条事件、不往外抛。
      if (options.fsThrows === true) {
        throw new Error('fs 用不了');
      }
      return {
        exists: () => Promise.resolve(false),
        readText: () => Promise.resolve(JSON.stringify({ script: SCRIPT })),
      };
    },
    on(event, listener) {
      const set = listeners.get(event) ?? new Set<Listener>();
      set.add(listener);
      listeners.set(event, set);
      return () => {
        set.delete(listener);
      };
    },
    emit(event, payload) {
      if (event === SESSION_CLEANUP_STATE_EVENT) {
        states.push(payload);
      }
    },
    effect(callback) {
      const dispose = callback();
      if (typeof dispose === 'function') {
        disposers.push(dispose);
      }
      return () => undefined;
    },
  };
  const executor: TimerExecutor = (program, args, execOptions) => {
    calls.push({ program, args: [...args], timeoutMs: execOptions.timeoutMs });
    if (options.executor) return options.executor(program, args, execOptions);
    return Promise.resolve({
      stdout: planLine('s-1'),
      stderr: '',
      exitCode: 0,
      timedOut: false,
    });
  };

  void applySessionCleanup(ctx, { dataDir: DATA_DIR }, { executor });
  return {
    calls,
    states,
    async dispatch(payload) {
      const pending = [...(listeners.get(SESSION_CLEANUP_COMMAND_EVENT) ?? [])].map((listener) =>
        listener(payload),
      );
      await Promise.all(pending);
      return states.at(-1);
    },
    // 卸载：插件宿主逆序收回 effect，这里按同样的顺序把定时器清掉。
    unload() {
      for (const dispose of [...disposers].reverse()) {
        void dispose();
      }
    },
  };
}

/** 假定时器只推进时钟，链路上的 await 还得让出几轮微任务。 */
async function advance(ms: number): Promise<void> {
  await vi.advanceTimersByTimeAsync(ms);
  for (let i = 0; i < 5; i += 1) {
    await Promise.resolve();
  }
}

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

    expect(harness.calls).toEqual([
      {
        program: execPath,
        args: [SCRIPT, '--clean', '--json'],
        timeoutMs: 30_000,
      },
    ]);
    // 跑完发的是已有的状态事件：op 还是 cleanAll，带确认标记。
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
    expect(harness.calls).toHaveLength(1);

    await advance(24 * HOUR_MS - MINUTE_MS);
    expect(harness.calls).toHaveLength(1);

    await advance(MINUTE_MS);
    expect(harness.calls).toHaveLength(2);

    await advance(24 * HOUR_MS);
    expect(harness.calls).toHaveLength(3);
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
    expect(harness.calls).toHaveLength(1);

    harness.unload();
    await advance(48 * HOUR_MS);

    expect(harness.calls).toHaveLength(1);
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
      executor: () => {
        active += 1;
        maxActive = Math.max(maxActive, active);
        return new Promise<{
          stdout: string;
          stderr: string;
          exitCode: number;
          timedOut: boolean;
        }>((resolve) => {
          gates.push(() => {
            active -= 1;
            resolve({ stdout: planLine('s-1'), stderr: '', exitCode: 0, timedOut: false });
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
    expect(harness.calls).toHaveLength(2);
    expect(gates).toHaveLength(1);

    gates.shift()?.();
    await Promise.all([first, second]);
    expect(maxActive).toBe(1);
    expect(harness.states.filter((state) => state['op'] === 'cleanAll')).toHaveLength(2);
  });
});
