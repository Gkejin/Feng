import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { describe, expect, it, vi } from 'vitest';
import type { UtilityProcess } from 'electron';
import { HANDSHAKE_MESSAGE_TYPE } from '../../packages/contracts/src/index';
import {
  buildBaseForkArgs,
  RETRY_BASE_MS,
  RETRY_MAX_MS,
  startSupervisedBase,
} from '../../apps/shell/src/daemon';
import type { ForkBase } from '../../apps/shell/src/daemon';
import type { DataDirs } from '../../apps/shell/src/data-root';
import {
  createStartModeTracker,
  nextStartMode,
  readFailuresPerStepOverride,
  STARTUP_HANDSHAKE_TIMEOUT_MS,
  startupHandshakeTimeoutMs,
  worstCaseDowngradeDurationMs,
} from '../../apps/shell/src/recovery';

const DATA_DIRS: DataDirs = {
  folder: 'C:\\data\\风',
  cache: 'C:\\data\\风\\缓存',
  app: 'C:\\data\\风\\缓存\\应用',
  logs: 'C:\\data\\风\\缓存\\日志',
  crashDumps: 'C:\\data\\风\\缓存\\崩溃转储',
  knowledgeIndex: 'C:\\data\\风\\缓存\\知识索引',
  settings: 'C:\\data\\风\\设置',
  pluginData: 'C:\\data\\风\\设置\\插件数据',
  fengHome: 'C:\\data\\风\\设置\\风',
};

const START_MODE_ENV_KEY = 'FENG_START_MODE';

interface FakeUtility {
  child: UtilityProcess;
  posted: unknown[];
}

function createFakeUtility(pid: number): FakeUtility {
  const stdout = new PassThrough();
  const posted: unknown[] = [];
  const emitter = Object.assign(new EventEmitter(), {
    pid,
    stdout,
    postMessage: (message: unknown): void => {
      posted.push(message);
    },
    kill: (): boolean => true,
  });
  return { child: emitter as unknown as UtilityProcess, posted };
}

function handshakeMessage(port: number) {
  return { type: HANDSHAKE_MESSAGE_TYPE, version: '0.1.0', port, token: 'abc' };
}

/** 拉起一次就记一次实际传给基座的档位，用来验证降档后环境变量跟着变。 */
function createForkRecorder(count: number): {
  forkBase: ForkBase & ReturnType<typeof vi.fn>;
  queue: FakeUtility[];
  modes: (string | undefined)[];
} {
  const queue = Array.from({ length: count }, (_unused, index) => createFakeUtility(7000 + index));
  const modes: (string | undefined)[] = [];
  let spawnIndex = 0;
  const forkBase = vi.fn<ForkBase>((_modulePath, _args, options) => {
    // electron 的 Env 没有索引签名，先收敛成普通字典再按常量取键。
    const env = (options.env ?? {}) as Record<string, string | undefined>;
    modes.push(env[START_MODE_ENV_KEY]);
    return queue[spawnIndex++]!.child;
  });
  return { forkBase, queue, modes };
}

describe('nextStartMode', () => {
  it('按 normal → last-good → safe 逐格往下，safe 之后无处可降', () => {
    expect(nextStartMode('normal')).toBe('last-good');
    expect(nextStartMode('last-good')).toBe('safe');
    expect(nextStartMode('safe')).toBeNull();
  });
});

describe('启动握手预算', () => {
  it('按最坏降档时长加余量算出预算', () => {
    // 3 档 × 每档最多 3 趟 × 5s 单趟握手 + 3 × 2s 最大退避 = 51s；加 2s 余量后取整到 55s。
    expect(RETRY_BASE_MS).toBe(500);
    expect(RETRY_MAX_MS).toBe(3_000);
    expect(worstCaseDowngradeDurationMs()).toBe(51_000);
    expect(STARTUP_HANDSHAKE_TIMEOUT_MS).toBe(55_000);
    expect(STARTUP_HANDSHAKE_TIMEOUT_MS).toBeGreaterThan(worstCaseDowngradeDurationMs());
  });

  it('每档失败次数变了，预算跟着变', () => {
    expect(worstCaseDowngradeDurationMs(4)).toBeGreaterThan(worstCaseDowngradeDurationMs(3));
    expect(startupHandshakeTimeoutMs(4)).toBeGreaterThan(startupHandshakeTimeoutMs(3));
    expect(startupHandshakeTimeoutMs(3)).toBe(55_000);
    expect(startupHandshakeTimeoutMs(4)).toBe(75_000);
  });
});

describe('createStartModeTracker', () => {
  it('连败三次降一档，降完失败计数清零', () => {
    const tracker = createStartModeTracker();
    expect(tracker.getMode()).toBe('normal');
    expect(tracker.recordFailureBeforeHandshake().downgraded).toBe(false);
    expect(tracker.recordFailureBeforeHandshake().downgraded).toBe(false);
    const third = tracker.recordFailureBeforeHandshake();
    expect(third.downgraded).toBe(true);
    expect(third.mode).toBe('last-good');
    // 新档位重新数：再两次还不降。
    expect(tracker.recordFailureBeforeHandshake().downgraded).toBe(false);
    expect(tracker.recordFailureBeforeHandshake().downgraded).toBe(false);
    expect(tracker.recordFailureBeforeHandshake().downgraded).toBe(true);
    expect(tracker.getMode()).toBe('safe');
  });

  it('safe 档连败三次就停，不再往下', () => {
    const tracker = createStartModeTracker({ initial: 'safe' });
    tracker.recordFailureBeforeHandshake();
    tracker.recordFailureBeforeHandshake();
    const third = tracker.recordFailureBeforeHandshake();
    expect(third.stopped).toBe(true);
    expect(tracker.isStopped()).toBe(true);
    expect(tracker.getMode()).toBe('safe');
  });

  it('握手成功清零失败计数，档位不动', () => {
    const tracker = createStartModeTracker();
    tracker.recordFailureBeforeHandshake();
    tracker.recordFailureBeforeHandshake();
    tracker.recordHandshake();
    expect(tracker.recordFailureBeforeHandshake().downgraded).toBe(false);
    expect(tracker.getMode()).toBe('normal');
  });

  it('失败次数可注入', () => {
    const tracker = createStartModeTracker({ failuresPerStep: 1 });
    expect(tracker.recordFailureBeforeHandshake().mode).toBe('last-good');
  });
});

describe('buildBaseForkArgs 的档位传递', () => {
  it('三档都写进环境变量，不传当 normal', () => {
    // electron 的 ForkOptions 用的是自己的 Env 类型，读环境变量统一收敛成普通字典。
    const envOf = (env: unknown): Record<string, string | undefined> =>
      (env ?? {}) as Record<string, string | undefined>;
    expect(
      envOf(buildBaseForkArgs('/repo/apps/shell/dist', DATA_DIRS).options.env)[START_MODE_ENV_KEY],
    ).toBe('normal');
    expect(
      envOf(
        buildBaseForkArgs('/repo/apps/shell/dist', DATA_DIRS, { startMode: 'last-good' }).options
          .env,
      )[START_MODE_ENV_KEY],
    ).toBe('last-good');
    expect(
      envOf(
        buildBaseForkArgs('/repo/apps/shell/dist', DATA_DIRS, { startMode: 'safe' }).options.env,
      )[START_MODE_ENV_KEY],
    ).toBe('safe');
  });
});

describe('startSupervisedBase 的降档', () => {
  it('同一档连败三次降到 last-good，传给基座的档位跟着变', async () => {
    vi.useFakeTimers();
    const { forkBase, queue, modes } = createForkRecorder(6);
    const daemon = startSupervisedBase(
      '/repo/apps/shell/dist',
      DATA_DIRS,
      undefined,
      forkBase,
      () => undefined,
    );
    expect(modes).toEqual(['normal']);

    for (let i = 0; i < 3; i += 1) {
      queue[i]!.child.emit('exit', 70);
      await vi.advanceTimersByTimeAsync(RETRY_MAX_MS);
    }

    // 前三次都在 normal 里重拉，第四次才换档。
    expect(modes).toEqual(['normal', 'normal', 'normal', 'last-good']);
    expect(daemon.getState().status).not.toBe('stopped');
    daemon.stop();
    vi.useRealTimers();
  });

  it('last-good 再连败三次降到 safe，safe 再连败三次停在 stopped', async () => {
    vi.useFakeTimers();
    const { forkBase, queue, modes } = createForkRecorder(12);
    const statuses: string[] = [];
    const daemon = startSupervisedBase(
      '/repo/apps/shell/dist',
      DATA_DIRS,
      undefined,
      forkBase,
      (status) => statuses.push(status),
    );

    for (let i = 0; i < 9; i += 1) {
      queue[i]!.child.emit('exit', 70);
      await vi.advanceTimersByTimeAsync(RETRY_MAX_MS);
    }

    expect(modes).toEqual([
      'normal',
      'normal',
      'normal',
      'last-good',
      'last-good',
      'last-good',
      'safe',
      'safe',
      'safe',
    ]);
    expect(statuses[statuses.length - 1]).toBe('stopped');
    expect(daemon.getState().status).toBe('stopped');
    vi.useRealTimers();
  });

  it('握手成功以后崩溃只重拉，不降档', async () => {
    vi.useFakeTimers();
    const { forkBase, queue, modes } = createForkRecorder(6);
    const handshakes: number[] = [];
    const daemon = startSupervisedBase(
      '/repo/apps/shell/dist',
      DATA_DIRS,
      (handshake) => handshakes.push(handshake.port),
      forkBase,
      () => undefined,
    );

    // 每一趟都握手成功再崩，连崩四次也不该降档。
    for (let i = 0; i < 4; i += 1) {
      queue[i]!.child.emit('message', handshakeMessage(52134 + i));
      await vi.advanceTimersByTimeAsync(0);
      queue[i]!.child.emit('exit', 1);
      await vi.advanceTimersByTimeAsync(RETRY_MAX_MS);
    }

    expect(handshakes).toEqual([52134, 52135, 52136, 52137]);
    expect(modes.every((mode) => mode === 'normal')).toBe(true);
    expect(daemon.getState().status).not.toBe('stopped');
    daemon.stop();
    vi.useRealTimers();
  });

  it('可以指定从哪一档开始，失败次数可注入', async () => {
    vi.useFakeTimers();
    const { forkBase, queue, modes } = createForkRecorder(4);
    startSupervisedBase(
      '/repo/apps/shell/dist',
      DATA_DIRS,
      undefined,
      forkBase,
      () => undefined,
      false,
      {
        startMode: 'last-good',
        failuresPerStep: 2,
      },
    );
    expect(modes).toEqual(['last-good']);

    for (let i = 0; i < 2; i += 1) {
      queue[i]!.child.emit('exit', 70);
      await vi.advanceTimersByTimeAsync(RETRY_MAX_MS);
    }
    expect(modes).toEqual(['last-good', 'last-good', 'safe']);
    vi.useRealTimers();
  });
});

describe('readFailuresPerStepOverride', () => {
  it('只认 1~5 的整数', () => {
    expect(readFailuresPerStepOverride({})).toBeNull();
    expect(readFailuresPerStepOverride({ FENG_START_MODE_FAILURES: '2' })).toBe(2);
    expect(readFailuresPerStepOverride({ FENG_START_MODE_FAILURES: '0' })).toBeNull();
    expect(readFailuresPerStepOverride({ FENG_START_MODE_FAILURES: '9' })).toBeNull();
    expect(readFailuresPerStepOverride({ FENG_START_MODE_FAILURES: 'abc' })).toBeNull();
  });
});
