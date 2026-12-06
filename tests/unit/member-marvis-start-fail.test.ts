/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-call */
// 覆盖：plugins/member-marvis、plugins/dispatch
import { describe, expect, it, vi } from 'vitest';
import { createCenterService } from '../../plugins/task-board/center-service.mjs';

const corePromise = import('../../plugins/member-marvis/index.mjs');
const dispatchUrl = new URL('../../plugins/dispatch/server/index.mjs', import.meta.url).href;
const { default: applyDispatch } = (await import(dispatchUrl)) as {
  default: (ctx: unknown, resources: unknown) => Promise<unknown>;
};

const COMMAND_EVENT = 'dispatch/command';
const ACP_COMMAND_EVENT = 'acp/command';
const ATTENTION_EVENT = 'member/attention';
const STATE_EVENT = 'dispatch/state';

type Listener = (payload: Record<string, unknown>) => void | Promise<void>;

interface FailureRecord {
  readonly taskId: string;
  readonly memberId: string;
  readonly reason: string;
}

interface RunningSession {
  readonly sessionId: string;
  readonly memberId: string;
  readonly status?: string;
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
  dispatchRaw(payload: Record<string, unknown>): Promise<void>;
  waitCommand(op: string): Promise<void>;
  emit(event: string, payload: Record<string, unknown>): Promise<void>;
  running(sessionId: string): RunningSession | undefined;
  failures(): FailureRecord[];
  task(id: string): CenterTask | undefined;
}

/** 派活插件单独跑起来：任务中心是真的，起会话只发事件，不起进程。 */
async function makeHarness(startAckTimeoutMs = 5_000): Promise<Harness> {
  const listeners = new Map<string, Listener[]>();
  const states: DispatchState[] = [];
  const commands: Record<string, unknown>[] = [];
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
      if (event === ACP_COMMAND_EVENT) commands.push(payload);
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
    // Marvis 在注册表里：会话自己拉起、不发进程，派活要等它回话确认收到题目。
    'member-registry:registry': {
      get: (memberId: string) => (memberId === 'marvis' ? { startAck: true } : undefined),
      list: () => [],
      // 派活装载时会把风自己登记进去：这里收下就行，用例不看它。
      register: () => undefined,
    },
  };
  const resources = {
    dataDir: '/data/dispatch',
    pluginDir: '/plugins/dispatch',
    startAckTimeoutMs,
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
    async dispatchRaw(payload) {
      for (const handler of [...(listeners.get(COMMAND_EVENT) ?? [])]) {
        await handler({ op: 'dispatch', ...payload });
      }
    },
    async waitCommand(op) {
      await vi.waitFor(() => {
        expect(commands.some((item) => item['op'] === op)).toBe(true);
      });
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

/** member-marvis 报上来的那帧「起不来」：照 index.mjs 的字段。 */
function marvisNotStarted(sessionId: string, body = '没有可用的 Marvis 启动器，不能静默拉起') {
  return {
    type: ATTENTION_EVENT,
    pluginId: 'member-marvis',
    memberId: 'marvis',
    sessionId,
    round: 0,
    reason: 'aborted',
    title: 'Marvis 起不来（没启动或连不上）',
    body,
    taskComplete: false,
  };
}

/** 连不上的假驱动：七个操作都在，connect 当场失败。 */
function unreachableDriver(message = '没有可用的 Marvis 启动器，不能静默拉起') {
  const fail = () => Promise.reject(new Error('不该走到这里'));
  return {
    connect: () => Promise.reject(new Error(message)),
    createConversation: fail,
    listConversations: () => Promise.resolve([]),
    getReply: fail,
    stop: () => Promise.resolve({ stopped: true }),
    listPendingCards: () => Promise.resolve([]),
    clickCard: fail,
    dispose: () => Promise.resolve(),
  };
}

describe('Marvis 没启动：派活当场失败退回，不挂在「在做」干等', () => {
  it('member-marvis 起会话连不上：当场报错，并发一帧 aborted 让派活把任务放回', async () => {
    const core = await corePromise;
    const events: { event: string; payload: any }[] = [];
    const service = (core.createMarvisService as any)({
      driver: unreachableDriver(),
      settings: { values: { 'concurrency.marvis': 1 } },
      emit(event: string, payload: any) {
        events.push({ event, payload });
      },
      pollMs: 0,
      pollAttempts: 1,
    });
    try {
      await expect(
        service.handleAcpCommand({
          op: 'start',
          memberId: 'marvis',
          sessionId: 'm9-t356',
          taskId: 't356',
        }),
      ).rejects.toThrow('不能静默拉起');
      // 没建会话、没占名额。
      expect(service.sessions.has('m9-t356')).toBe(false);
      expect(service.activeCount()).toBe(0);
      // 派活收到的这帧写着没启动或连不上，还带着原因。
      const attention = events.find((item) => item.event === ATTENTION_EVENT);
      expect(attention?.payload.reason).toBe('aborted');
      expect(String(attention?.payload.title)).toContain('没启动');
      expect(String(attention?.payload.body)).toContain('不能静默拉起');
    } finally {
      await service.dispose();
    }
  });

  it('拉起后调试端口一直不通：报失败时叫人先彻底退出 Marvis 再用风打开', async () => {
    const core = await corePromise;
    const events: { event: string; payload: any }[] = [];
    const service = (core.createMarvisService as any)({
      driver: unreachableDriver('Marvis 已拉起，但调试端口 9222 一直没有通'),
      settings: { values: { 'concurrency.marvis': 1 } },
      emit(event: string, payload: any) {
        events.push({ event, payload });
      },
      pollMs: 0,
      pollAttempts: 1,
    });
    try {
      await expect(
        service.handleAcpCommand({
          op: 'start',
          memberId: 'marvis',
          sessionId: 'm9-t1173',
          taskId: 't1173',
        }),
      ).rejects.toThrow('调试端口 9222 一直没有通');
      expect(service.sessions.has('m9-t1173')).toBe(false);
      const attention = events.find((item) => item.event === ATTENTION_EVENT);
      expect(attention?.payload.reason).toBe('aborted');
      expect(String(attention?.payload.body)).toContain('调试端口 9222 一直没有通');
      expect(String(attention?.payload.body)).toContain('先彻底退出 Marvis');
      expect(String(attention?.payload.body)).toContain('用风打开 Marvis');
      const notice = events.find(
        (item) => item.event === 'dispatch/notice' && item.payload.kind === 'marvis_problem',
      );
      expect(String(notice?.payload.message)).toContain('先彻底退出 Marvis');
    } finally {
      await service.dispose();
    }
  });

  it('派活等不到 Marvis 起来：记派活失败带原因、中心那件放回队里', async () => {
    const harness = await makeHarness();
    const sessionId = 'm9-t356';
    const pending = harness.dispatchRaw({
      taskId: 't356',
      sessionId,
      memberId: 'marvis',
      title: '任务 t356',
      text: '把 t356 改好',
    });
    // 派活把话发出去、等回话；这时中心那件刚领下来，还没算进行中。
    await harness.waitCommand('prompt');
    expect(harness.task('t356')?.status).toBe('claimed');

    await harness.emit(ATTENTION_EVENT, marvisNotStarted(sessionId));
    await pending;

    // 回执带着原因：Marvis 没启动。
    const failure = harness.failures().find((item) => item.taskId === 't356');
    expect(failure?.memberId).toBe('marvis');
    expect(failure?.reason).toContain('没启动');
    expect(failure?.reason).toContain('不能静默拉起');
    // 中心那件放回队里，不再挂着「在做」。
    expect(harness.task('t356')?.status).toBe('open');
    expect(harness.task('t356')?.claim).toBeNull();
    // 这条会话也不留在在跑表里。
    expect(harness.running(sessionId)?.status).toBe('closed');
  });

  it('成员一直不回话：到点按没起来算，记失败放回队里', async () => {
    const harness = await makeHarness(30);
    const sessionId = 'm9-silent';
    const pending = harness.dispatchRaw({
      taskId: 'silent',
      sessionId,
      memberId: 'marvis',
      title: '任务 silent',
      text: '把 silent 改好',
    });
    await pending;

    const failure = harness.failures().find((item) => item.taskId === 'silent');
    expect(failure?.reason).toContain('没回话');
    expect(harness.task('silent')?.status).toBe('open');
    expect(harness.task('silent')?.claim).toBeNull();
  });
});
