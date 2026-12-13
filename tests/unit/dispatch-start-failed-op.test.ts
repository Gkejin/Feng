// 覆盖：plugins/dispatch
import { describe, expect, it } from 'vitest';
import { createCenterService } from '../../plugins/task-board/center-service.mjs';

const dispatchUrl = new URL('../../plugins/dispatch/server/index.mjs', import.meta.url).href;
const { default: applyDispatch } = (await import(dispatchUrl)) as {
  default: (ctx: unknown, resources: unknown) => Promise<unknown>;
};

const COMMAND_EVENT = 'dispatch/command';
const ATTENTION_EVENT = 'member/attention';
const ACP_COMMAND_EVENT = 'acp/command';
const ACP_STATE_EVENT = 'acp/state';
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
  dispatch(payload: Record<string, unknown>): Promise<void>;
  emit(event: string, payload: Record<string, unknown>): Promise<void>;
  running(sessionId: string): RunningSession | undefined;
  failures(): FailureRecord[];
  task(id: string): CenterTask | undefined;
  /** 这条会话收到过的 acp 命令（start、prompt、kill-parent、mark-failed-start……）。 */
  acpOps(sessionId: string): string[];
  clearAcp(): void;
}

async function makeHarness(): Promise<Harness> {
  const listeners = new Map<string, Listener[]>();
  const states: DispatchState[] = [];
  const acp: Record<string, unknown>[] = [];
  const center = createCenterService({ now: () => 1_000 });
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
      if (event === ACP_COMMAND_EVENT) acp.push(payload);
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
    sessionProbeTimeoutMs: 60 * 60_000,
    timer: {
      setInterval() {
        return { dispose: () => undefined };
      },
      setTimeout() {
        return { dispose: () => undefined };
      },
    },
  };
  await applyDispatch(ctx, resources);
  return {
    center,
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
    acpOps(sessionId) {
      return acp
        .filter((item) => item['sessionId'] === sessionId)
        .map((item) => (typeof item['op'] === 'string' ? item['op'] : ''));
    },
    clearAcp() {
      acp.length = 0;
    },
  };
}

/** 在跑表里怎么记这条会话：没落 status 就是在跑（只有 closed / idle 才落）。 */
function runningStatus(harness: Harness, sessionId: string): string {
  const session = harness.running(sessionId);
  if (session === undefined) return 'missing';
  return session.status ?? 'running';
}

/** 派一件给成员，会话登记成在跑（真实环境里是 acp/state 帧）。 */
async function dispatchOne(harness: Harness, taskId: string): Promise<string> {
  const sessionId = `m9-${taskId}`;
  await harness.dispatch({
    taskId,
    sessionId,
    memberId: 'marvis',
    title: `任务 ${taskId}`,
    text: `把 ${taskId} 改好`,
  });
  await harness.emit(ACP_STATE_EVENT, { sessionId, memberId: 'marvis', status: 'running' });
  return sessionId;
}

/** 派一件给成员，但不补 acp/state 帧：模拟会话派出后一帧都没回（起会话当场就没起来）。 */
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

/** 照 driver.mjs 起会话失败那条 attention 的字段：写明是哪条命令失败、是不是 start 那一步。 */
function attentionOf(
  sessionId: string,
  fields: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    type: ATTENTION_EVENT,
    pluginId: 'acp-driver',
    memberId: 'marvis',
    sessionId,
    round: 0,
    reason: 'aborted',
    title: 'ACP 命令失败',
    body: '命令报错',
    taskComplete: false,
    ...fields,
  };
}

describe('失败事件按 op / startFailed 认，不按标题文字猜', () => {
  it.each(['set-model', 'cancel', 'prompt'])(
    '在跑的会话中途 %s 失败：不标已关、不杀进程、不吞后面的发话、不放回队里',
    async (op) => {
      const harness = await makeHarness();
      const taskId = `mid-${op}`;
      const sessionId = await dispatchOne(harness, taskId);
      expect(harness.task(taskId)?.status).toBe('claimed');
      harness.clearAcp();

      await harness.emit(
        ATTENTION_EVENT,
        attentionOf(sessionId, { op, startFailed: false, body: `${op} 失败：不认识的模型` }),
      );

      // 会话还在跑：没被标成已关，也没被杀进程。
      expect(runningStatus(harness, sessionId)).toBe('running');
      expect(harness.acpOps(sessionId)).not.toContain('kill-parent');
      // 没发 mark-failed-start：后面排队的 prompt 照旧放过去，不被当成空转吞掉。
      expect(harness.acpOps(sessionId)).not.toContain('mark-failed-start');
      // 不记派活失败、不放回队里。
      expect(harness.failures()).toHaveLength(0);
      expect(harness.task(taskId)?.status).not.toBe('open');
    },
  );

  it('起会话那一步失败（op 是 start、startFailed 为 true）：照旧收口、放回队里', async () => {
    const harness = await makeHarness();
    const sessionId = await dispatchWithoutFrame(harness, 'start-fail');
    expect(harness.task('start-fail')?.status).toBe('claimed');
    harness.clearAcp();

    await harness.emit(
      ATTENTION_EVENT,
      attentionOf(sessionId, { op: 'start', startFailed: true, body: 'spawn agy ENOENT' }),
    );

    expect(runningStatus(harness, sessionId)).toBe('closed');
    const failure = harness.failures().find((item) => item.taskId === 'start-fail');
    expect(failure?.reason).toContain('spawn agy ENOENT');
    expect(harness.acpOps(sessionId)).toContain('kill-parent');
    expect(harness.acpOps(sessionId)).toContain('mark-failed-start');
    expect(harness.task('start-fail')?.status).toBe('open');
    expect(harness.task('start-fail')?.claim).toBeNull();
  });

  it('起会话失败时会话已在在跑表里：照旧收口', async () => {
    const harness = await makeHarness();
    const sessionId = await dispatchOne(harness, 'start-fail-running');
    harness.clearAcp();

    await harness.emit(
      ATTENTION_EVENT,
      attentionOf(sessionId, { op: 'start', startFailed: true, body: 'spawn agy ENOENT' }),
    );

    expect(runningStatus(harness, sessionId)).toBe('closed');
    expect(harness.failures().find((item) => item.taskId === 'start-fail-running')).toBeDefined();
    expect(harness.acpOps(sessionId)).toContain('kill-parent');
    expect(harness.task('start-fail-running')?.status).toBe('open');
  });

  it('老驱动不带 startFailed 和 op：在跑表里的照原来的认法，文案认得出就收口', async () => {
    const harness = await makeHarness();
    const sessionId = await dispatchOne(harness, 'old-driver-running');
    harness.clearAcp();

    // 老式事件一字不改走原来的认法：在跑表里有的靠文案认。
    await harness.emit(
      ATTENTION_EVENT,
      attentionOf(sessionId, { body: 'ACP 命令失败：spawn agy ENOENT' }),
    );

    expect(runningStatus(harness, sessionId)).toBe('closed');
    expect(
      harness.failures().find((item) => item.taskId === 'old-driver-running')?.reason,
    ).toContain('spawn agy ENOENT');
    expect(harness.acpOps(sessionId)).toContain('kill-parent');
    expect(harness.acpOps(sessionId)).toContain('mark-failed-start');
    expect(harness.task('old-driver-running')?.status).toBe('open');
  });

  it('老驱动不带 startFailed 和 op：在跑表里、文案认不出是中途出毛病的不动', async () => {
    const harness = await makeHarness();
    const sessionId = await dispatchOne(harness, 'old-driver-midway');
    harness.clearAcp();

    await harness.emit(
      ATTENTION_EVENT,
      attentionOf(sessionId, { title: '成员会话报错', body: '切模型没成：不认识的模型' }),
    );

    expect(runningStatus(harness, sessionId)).toBe('running');
    expect(harness.acpOps(sessionId)).not.toContain('kill-parent');
    expect(harness.acpOps(sessionId)).not.toContain('mark-failed-start');
    expect(harness.failures()).toHaveLength(0);
    expect(harness.task('old-driver-midway')?.status).not.toBe('open');
  });

  it('Marvis 式起不来（不带 op、round 0、已在在跑表）：照旧收口', async () => {
    const harness = await makeHarness();
    const sessionId = await dispatchOne(harness, 'marvis-nostart');
    harness.clearAcp();

    await harness.emit(ATTENTION_EVENT, {
      ...attentionOf(sessionId, { body: 'Marvis 打开了，但风一直连不上它' }),
      pluginId: 'member-marvis',
      title: 'Marvis 起不来（没启动或连不上）',
    });

    expect(runningStatus(harness, sessionId)).toBe('closed');
    expect(harness.failures().find((item) => item.taskId === 'marvis-nostart')?.reason).toContain(
      'Marvis 起不来',
    );
    expect(harness.acpOps(sessionId)).toContain('kill-parent');
    expect(harness.acpOps(sessionId)).toContain('mark-failed-start');
    expect(harness.task('marvis-nostart')?.status).toBe('open');
  });

  it('写明 start 失败但派活既没这条会话也没派出去的那件：不理', async () => {
    const harness = await makeHarness();
    harness.clearAcp();

    await harness.emit(
      ATTENTION_EVENT,
      attentionOf('someone-else-session', { op: 'start', startFailed: true }),
    );

    expect(harness.failures()).toHaveLength(0);
    expect(harness.acpOps('someone-else-session')).toHaveLength(0);
  });

  it('老驱动不带 startFailed 和 op：一帧没回的那条照旧按起会话失败收口', async () => {
    const harness = await makeHarness();
    const sessionId = await dispatchWithoutFrame(harness, 'old-driver-noframe');
    harness.clearAcp();

    await harness.emit(ATTENTION_EVENT, attentionOf(sessionId, { body: 'stdout 已关闭' }));

    expect(runningStatus(harness, sessionId)).toBe('closed');
    expect(
      harness.failures().find((item) => item.taskId === 'old-driver-noframe')?.reason,
    ).toContain('stdout 已关闭');
    expect(harness.acpOps(sessionId)).toContain('mark-failed-start');
    expect(harness.task('old-driver-noframe')?.status).toBe('open');
  });
});
