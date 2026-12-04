import { describe, expect, it, vi } from 'vitest';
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
  tick(): void;
  dispatch(payload: Record<string, unknown>): Promise<void>;
  emit(event: string, payload: Record<string, unknown>): Promise<void>;
  running(sessionId: string): RunningSession | undefined;
  failures(): FailureRecord[];
  task(id: string): CenterTask | undefined;
}

async function makeHarness(): Promise<Harness> {
  const listeners = new Map<string, Listener[]>();
  const states: DispatchState[] = [];
  let tick: (() => void) | null = null;
  const center = createCenterService({ now: () => 1_000 });
  // 派活每 30 秒一拍会调 syncCenterMirrors：把那一拍留下来，用例自己叫。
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
    timer: {
      setInterval(callback: () => void) {
        tick = callback;
        return { dispose: () => undefined };
      },
    },
  };
  await applyDispatch(ctx, resources);
  return {
    center,
    renews: () => renew.mock.calls.length,
    tick() {
      tick?.();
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

/** 把时钟往后拨 offsetMs 再跑一拍，跑完拨回来。 */
function tickAt(harness: Harness, offsetMs: number): void {
  const base = Date.now();
  const nowSpy = vi.spyOn(Date, 'now').mockReturnValue(base + offsetMs);
  try {
    harness.tick();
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

  it('收到后再过一拍，syncCenterMirrors 不再给中心那件续租', async () => {
    const harness = await makeHarness();
    const sessionId = await dispatchOne(harness, 'no-renew');
    // 暂停派活：这一拍只管续租，不让任务中心自己把放回队里那件重新派出去。
    await harness.emit(ACP_PAUSE_EVENT, { paused: true });

    // 起不来之前这一拍本来会续一次。
    harness.tick();
    expect(harness.renews()).toBe(1);

    await harness.emit(ATTENTION_EVENT, startFailed(sessionId));
    // 把时间推过续租间隔（60 秒）：还续的话这一拍一定续。
    const realNow = Date.now();
    const nowSpy = vi.spyOn(Date, 'now').mockReturnValue(realNow + 5 * 60_000);
    try {
      harness.tick();
    } finally {
      nowSpy.mockRestore();
    }

    expect(harness.renews()).toBe(1);
    expect(harness.task('no-renew')?.status).toBe('open');
  });
});

describe('会话没回帧就不续租', () => {
  it('派出不到 10 分钟、一帧都没回：照常续租', async () => {
    const harness = await makeHarness();
    await dispatchWithoutFrame(harness, 'no-frame-early');
    // 暂停派活：这一拍只管续租，不让任务中心自己把件重新派出去。
    await harness.emit(ACP_PAUSE_EVENT, { paused: true });

    tickAt(harness, 5 * 60_000);

    expect(harness.renews()).toBe(1);
    expect(harness.task('no-frame-early')?.status).toBe('claimed');
  });

  it('派出满 10 分钟、一帧都没回：不再续租', async () => {
    const harness = await makeHarness();
    await dispatchWithoutFrame(harness, 'no-frame-late');
    await harness.emit(ACP_PAUSE_EVENT, { paused: true });

    tickAt(harness, 11 * 60_000);

    expect(harness.renews()).toBe(0);
  });

  it('收到过回帧的，过了 10 分钟照常续租', async () => {
    const harness = await makeHarness();
    // dispatchOne 会补一条 acp/state 回帧。
    await dispatchOne(harness, 'framed-late');
    await harness.emit(ACP_PAUSE_EVENT, { paused: true });

    tickAt(harness, 11 * 60_000);

    expect(harness.renews()).toBe(1);
  });
});
