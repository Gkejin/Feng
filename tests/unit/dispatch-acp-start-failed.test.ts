import { describe, expect, it, vi } from 'vitest';
import { createCenterDispatcher } from '../../plugins/dispatch/center-dispatch.mjs';
import { createCenterService } from '../../plugins/task-board/center-service.mjs';

const dispatchUrl = new URL('../../plugins/dispatch/server/index.mjs', import.meta.url).href;
const { default: applyDispatch } = (await import(dispatchUrl)) as {
  default: (ctx: unknown, resources: unknown) => Promise<unknown>;
};

const COMMAND_EVENT = 'dispatch/command';
const ATTENTION_EVENT = 'member/attention';
const ACP_STATE_EVENT = 'acp/state';
const ACP_PAUSE_EVENT = 'acp/pause';
const STATE_EVENT = 'dispatch/state';

type Listener = (payload: Record<string, unknown>) => void | Promise<void>;

interface RunningSession {
  readonly sessionId: string;
  readonly memberId: string;
  readonly status?: string;
}

interface FailureRecord {
  readonly taskId: string;
  readonly memberId: string;
  readonly reason: string;
}

interface DispatchState {
  readonly runningSessions: RunningSession[];
  readonly dispatchFailures: FailureRecord[];
}

interface CenterTask {
  readonly id: string;
  readonly status: string;
  readonly claim: Record<string, unknown> | null;
}

interface Harness {
  readonly center: ReturnType<typeof createCenterService>;
  renews(): number;
  intervals(): number;
  scan(): void;
  dispatch(payload: Record<string, unknown>): Promise<void>;
  emit(event: string, payload: Record<string, unknown>): Promise<void>;
  running(sessionId: string): RunningSession | undefined;
  failures(): FailureRecord[];
  task(id: string): CenterTask | undefined;
}

async function makeHarness(): Promise<Harness> {
  const listeners = new Map<string, Listener[]>();
  const states: DispatchState[] = [];
  let scan: (() => void) | null = null;
  let intervals = 0;
  const center = createCenterService({ now: () => 1_000 });
  // 续租由 ACP 回帧和静默会话扫描推着走：把扫描那一下留下来，用例自己叫。
  const renew = vi.spyOn(center, 'renew');
  const latest = (): DispatchState =>
    states[states.length - 1] ?? { runningSessions: [], dispatchFailures: [] };
  const ctx: Record<string, unknown> = {
    emit(event: string, payload: Record<string, unknown>): void {
      if (
        event === STATE_EVENT &&
        typeof payload['state'] === 'object' &&
        payload['state'] !== null
      ) {
        states.push(payload['state'] as DispatchState);
      }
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
    'task-board:center': center,
  };
  const resources = {
    dataDir: '/data/dispatch',
    pluginDir: '/plugins/dispatch',
    // 探活窗口放到一小时：这组用例只看续租，不让问活那条定时器抢走这一拍。
    sessionProbeTimeoutMs: 60 * 60_000,
    timer: {
      setInterval() {
        intervals += 1;
        return { dispose: () => undefined };
      },
      setTimeout(callback: () => void) {
        scan = callback;
        return { dispose: () => undefined };
      },
    },
  };
  await applyDispatch(ctx, resources);
  return {
    center,
    renews: () => renew.mock.calls.length,
    intervals: () => intervals,
    scan() {
      scan?.();
    },
    async dispatch(payload) {
      for (const handler of [...(listeners.get(COMMAND_EVENT) ?? [])]) {
        await handler({ op: 'dispatch', ...payload });
      }
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
    },
    async emit(event, payload) {
      for (const handler of [...(listeners.get(event) ?? [])]) {
        await handler(payload);
      }
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
    },
    running(sessionId) {
      return latest().runningSessions.find((item) => item.sessionId === sessionId);
    },
    failures() {
      return latest().dispatchFailures;
    },
    task(id) {
      return (center.view().tasks as unknown as CenterTask[]).find((item) => item.id === id);
    },
  };
}

/** 在跑表里怎么记这条会话：没落 status 就是在跑（只有 closed / idle 才落）。 */
function runningStatus(harness: Harness, sessionId: string): string {
  const session = harness.running(sessionId);
  if (session === undefined) return 'missing';
  return session.status ?? 'running';
}

/** 派一件给成员，返回派活用的会话号。 */
async function dispatchOne(harness: Harness, taskId: string): Promise<string> {
  const sessionId = `m9-${taskId}`;
  await harness.dispatch({
    taskId,
    sessionId,
    memberId: 'marvis',
    title: `任务 ${taskId}`,
    text: `把 ${taskId} 改好`,
  });
  // 会话登记成在跑：真实环境里是 acp/state 帧。
  await harness.emit(ACP_STATE_EVENT, { sessionId, memberId: 'marvis', status: 'running' });
  return sessionId;
}

/** 派一件给成员，但不补 acp/state 帧：模拟会话派出后一帧都没回。 */
async function dispatchWithoutFrame(harness: Harness, taskId: string): Promise<string> {
  const sessionId = `m9-${taskId}`;
  await harness.dispatch({
    taskId,
    sessionId,
    memberId: 'marvis',
    title: `任务 ${taskId}`,
    text: `把 ${taskId} 改好`,
  });
  return sessionId;
}

/** 把时钟往后拨 offsetMs 再跑一次静默会话扫描，跑完拨回来。 */
function scanAt(harness: Harness, offsetMs: number): void {
  const base = Date.now();
  const nowSpy = vi.spyOn(Date, 'now').mockReturnValue(base + offsetMs);
  try {
    harness.scan();
  } finally {
    nowSpy.mockRestore();
  }
}

/** acp-driver 起会话失败时发的那条 attention（照 driver.mjs 的字段）。 */
function startFailed(
  sessionId: string,
  body = '起不来：spawn agy ENOENT',
): Record<string, unknown> {
  return {
    type: ATTENTION_EVENT,
    pluginId: 'acp-driver',
    memberId: 'marvis',
    sessionId,
    round: 0,
    reason: 'aborted',
    title: 'ACP 命令失败',
    body,
    taskComplete: false,
  };
}

describe('成员会话起不来（ACP 命令失败）', () => {
  it('在跑的那条标成已关、记派活失败带原因、中心那件放回队里', async () => {
    const harness = await makeHarness();
    const sessionId = await dispatchOne(harness, 'start-fail');

    // 派出去就标了在做：中心那件是 claimed。
    expect(harness.task('start-fail')?.status).toBe('claimed');
    expect(runningStatus(harness, sessionId)).toBe('running');

    await harness.emit(ATTENTION_EVENT, startFailed(sessionId));

    // 会话标成已关：不再算在跑。
    expect(runningStatus(harness, sessionId)).toBe('closed');
    // 派活失败记下了这件、这个人、这个原因。
    const failure = harness.failures().find((item) => item.taskId === 'start-fail');
    expect(failure?.memberId).toBe('marvis');
    expect(failure?.reason).toContain('spawn agy ENOENT');
    // 中心那件放回队里，不再挂着「在做」。
    expect(harness.task('start-fail')?.status).toBe('open');
    expect(harness.task('start-fail')?.claim).toBeNull();
  });

  it('不认识的会话收到 aborted：在跑表、失败记录、中心都不变', async () => {
    const harness = await makeHarness();
    const sessionId = await dispatchOne(harness, 'keep-going');
    expect(harness.task('keep-going')?.status).toBe('claimed');

    await harness.emit(ATTENTION_EVENT, startFailed('not-our-session', '起不来：spawn ENOENT'));

    expect(runningStatus(harness, sessionId)).toBe('running');
    expect(harness.failures()).toHaveLength(0);
    expect(harness.task('keep-going')?.status).toBe('claimed');
  });

  it('收到后再扫一次，syncCenterMirrors 不再给中心那件续租', async () => {
    const harness = await makeHarness();
    const sessionId = await dispatchOne(harness, 'no-renew');
    // 暂停派活：这一拍只管续租，不让任务中心自己把放回队里那件重新派出去。
    await harness.emit(ACP_PAUSE_EVENT, { paused: true });

    // 回帧当场就续了一次（续租由事件推着走）；把时间推过续租间隔，扫描再续一次。
    expect(harness.renews()).toBe(1);
    scanAt(harness, 5 * 60_000);
    expect(harness.renews()).toBe(2);

    await harness.emit(ATTENTION_EVENT, startFailed(sessionId));
    // 起不来之后再推 5 分钟：还续的话这一扫一定续。
    scanAt(harness, 10 * 60_000);

    expect(harness.renews()).toBe(2);
    expect(harness.task('no-renew')?.status).toBe('open');
  });
});

describe('会话没起来就放回队里，不按中途中断作废', () => {
  it('ACP 命令失败、一帧没回：放进队里等重派，不cancel', async () => {
    const harness = await makeHarness();
    // 会话派出后一帧都没回：起会话失败时 running 表里没有这条。
    const sessionId = await dispatchWithoutFrame(harness, 'acp-command-failed');
    expect(harness.task('acp-command-failed')?.status).toBe('claimed');

    await harness.emit(ATTENTION_EVENT, startFailed(sessionId, '未知原因，会话没建起来'));

    expect(runningStatus(harness, sessionId)).toBe('closed');
    const failure = harness.failures().find((item) => item.taskId === 'acp-command-failed');
    expect(failure?.reason).toContain('ACP 命令失败');
    expect(harness.task('acp-command-failed')?.status).toBe('open');
    expect(harness.task('acp-command-failed')?.claim).toBeNull();
  });

  it('stdout 已关闭、一帧没回：放进队里等重派，不cancel', async () => {
    const harness = await makeHarness();
    const sessionId = await dispatchWithoutFrame(harness, 'stdout-closed');
    expect(harness.task('stdout-closed')?.status).toBe('claimed');

    await harness.emit(ATTENTION_EVENT, startFailed(sessionId, '假成员 stdout 已关闭'));

    expect(runningStatus(harness, sessionId)).toBe('closed');
    const failure = harness.failures().find((item) => item.taskId === 'stdout-closed');
    expect(failure?.reason).toContain('stdout 已关闭');
    expect(harness.task('stdout-closed')?.status).toBe('open');
    expect(harness.task('stdout-closed')?.claim).toBeNull();
  });

  it('真正中途被停：照原来的路作废，不放回队里', async () => {
    const harness = await makeHarness();
    const sessionId = await dispatchOne(harness, 'mid-stop');
    // 别让中心把作废后空出的名额又派一轮，这一例只看那件的收口。
    await harness.emit(ACP_PAUSE_EVENT, { paused: true });
    expect(harness.task('mid-stop')?.status).toBe('claimed');

    await harness.emit(ATTENTION_EVENT, {
      ...startFailed(sessionId),
      title: '成员已停下',
      body: '这一轮已请求停止。',
    });

    expect(harness.task('mid-stop')?.status).toBe('cancelled');
    expect(harness.failures()).toHaveLength(0);
  });
});

describe('会话没回帧就不续租', () => {
  it('派出不到 10 分钟、一帧都没回：照常续租', async () => {
    const harness = await makeHarness();
    await dispatchWithoutFrame(harness, 'no-frame-early');
    // 暂停派活：这一拍只管续租，不让任务中心自己把件重新派出去。
    await harness.emit(ACP_PAUSE_EVENT, { paused: true });

    scanAt(harness, 5 * 60_000);

    expect(harness.renews()).toBe(1);
    expect(harness.task('no-frame-early')?.status).toBe('claimed');
  });

  it('派出满 10 分钟、一帧都没回：不再续租', async () => {
    const harness = await makeHarness();
    await dispatchWithoutFrame(harness, 'no-frame-late');
    await harness.emit(ACP_PAUSE_EVENT, { paused: true });

    scanAt(harness, 11 * 60_000);

    expect(harness.renews()).toBe(0);
  });

  it('收到过回帧的，过了 10 分钟照常续租', async () => {
    const harness = await makeHarness();
    // dispatchOne 会补一条 acp/state 回帧：回帧当场续一次，过了 10 分钟那一扫再续一次。
    await dispatchOne(harness, 'framed-late');
    await harness.emit(ACP_PAUSE_EVENT, { paused: true });

    scanAt(harness, 11 * 60_000);

    expect(harness.renews()).toBe(2);
  });
});
// ---- 起会话 120 秒超时：不干等租约、迟到结果不改任务 ----
describe('起会话超时（120 秒）', () => {
  const scheduler = { role: 'scheduler', memberId: 'main-brain' } as const;

  function setup(start: () => Promise<void>) {
    let now = 1_000;
    const center = createCenterService({ now: () => now });
    const logs: string[] = [];
    const closed: string[] = [];
    let timerCallback: (() => void) | null = null;
    let timerDelay = 0;
    const dispatcher = createCenterDispatcher({
      center: () => center,
      plan: (request: { memberId?: string }) => ({ memberId: request.memberId ?? 'marvis' }),
      freeSlots: () => 1,
      limitOf: () => 1,
      newSessionId: (memberId: string, taskId: string) => `${taskId}-${memberId}-s1`,
      prepareWorkspace: () => Promise.resolve({ cwd: 'D:/tmp/work' }),
      start,
      close: ({ sessionId }: { sessionId: string }) => closed.push(sessionId),
      prompt: () => undefined,
      collectChanges: () => Promise.resolve({ changedFiles: [] }),
      headOf: () => Promise.resolve('h'),
      snapshot: () => Promise.resolve({ head: 'h', dirty: {} }),
      paused: () => false,
      now: () => now,
      log: (text: string) => logs.push(text),
      recordSkipped: () => undefined,
      setTimeout: (callback: () => void, delay: number) => {
        timerCallback = callback;
        timerDelay = delay;
        return 1;
      },
      clearTimeout: () => {
        timerCallback = null;
      },
    });
    const published = center.publish(scheduler, {
      dispatchNow: true,
      title: '起会话挂住的活',
      goal: '能用',
      repoPath: 'D:/repo',
      writeScope: ['a.ts'],
      steps: ['把 a.ts 改好'],
      verify: '看结果',
    });
    const taskId: string =
      published.task?.id ??
      (() => {
        throw new Error(published.error);
      })();
    return {
      center,
      dispatcher,
      taskId,
      logs,
      closed,
      failNow: () => {
        now += 121_000;
        timerCallback?.();
        timerCallback = null;
      },
      delay: () => timerDelay,
      task: () =>
        (
          center.view().tasks as unknown as {
            id: string;
            status: string;
            failures: { kind: string; message: string }[];
          }[]
        ).find((item) => item.id === taskId),
    };
  }

  it('start 一直不返回：走过 120 秒后放回排队中、失败记录多一条、日志写明超时', async () => {
    let resolveStart: () => void = () => undefined;
    const start = () =>
      new Promise<void>((resolve) => {
        resolveStart = resolve;
      });
    const env = setup(start);
    const before = env.task()!.failures.length;
    const running = env.dispatcher.tick();
    await vi.waitFor(() => expect(env.delay()).toBe(120_000));
    env.failNow();
    await running;
    expect(env.task()!.status).toBe('open');
    expect(env.task()!.failures.length).toBe(before + 1);
    expect(env.task()!.failures[before]!.kind).toBe('cannot_start');
    expect(env.task()!.failures[before]!.message).toContain('起会话超时');
    expect(env.logs.some((line) => line.includes(`起会话超时：${env.taskId} 成员 marvis`))).toBe(
      true,
    );
    resolveStart();
  });

  it('超时后 start 才返回：任务状态不变、那个会话被关掉', async () => {
    let resolveStart: () => void = () => undefined;
    const start = () =>
      new Promise<void>((resolve) => {
        resolveStart = resolve;
      });
    const env = setup(start);
    const running = env.dispatcher.tick();
    await vi.waitFor(() => expect(env.delay()).toBe(120_000));
    env.failNow();
    await running;
    const statusAfterTimeout = env.task()!.status;
    const failuresAfterTimeout = env.task()!.failures.length;
    resolveStart();
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(env.task()!.status).toBe(statusAfterTimeout);
    expect(env.task()!.failures.length).toBe(failuresAfterTimeout);
    expect(env.closed).toContain(`${env.taskId}-marvis-s1`);
  });
});
