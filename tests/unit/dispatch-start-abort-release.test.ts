// 覆盖：plugins/dispatch 起会话报 aborted 放名额、意外退出标失联报上级且不自动重派
import { describe, expect, it, vi } from 'vitest';
import { createCenterService } from '../../plugins/task-board/center-service.mjs';

const dispatchUrl = new URL('../../plugins/dispatch/server/index.mjs', import.meta.url).href;
const { default: applyDispatch } = (await import(dispatchUrl)) as {
  default: (ctx: unknown, resources: unknown) => Promise<unknown>;
};

const COMMAND_EVENT = 'dispatch/command';
const ACP_COMMAND_EVENT = 'acp/command';
const ATTENTION_EVENT = 'member/attention';
const ACP_STATE_EVENT = 'acp/state';
const STATE_EVENT = 'dispatch/state';
const NOTICE_EVENT = 'dispatch/notice';

type Listener = (payload: Record<string, unknown>) => void | Promise<void>;

interface RunningSession {
  readonly sessionId: string;
  readonly memberId: string;
  readonly status?: string;
}

interface DispatchState {
  readonly runningSessions: RunningSession[];
  readonly unexpectedExits?: Record<string, string[]>;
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
  commandCount(op: string): number;
  emit(event: string, payload: Record<string, unknown>): Promise<void>;
  running(sessionId: string): RunningSession | undefined;
  /** 还占着名额的会话数（closed / idle 不算）。 */
  activeSessions(): number;
  unexpectedExits(taskId: string): string[];
  task(id: string): CenterTask | undefined;
  notices(): Record<string, unknown>[];
}

/** member-marvis 那类自己拉起会话的成员：派活要等它回话确认收到题目。 */
async function makeHarness(): Promise<Harness> {
  const listeners = new Map<string, Listener[]>();
  const states: DispatchState[] = [];
  const commands: Record<string, unknown>[] = [];
  const notices: Record<string, unknown>[] = [];
  const center = createCenterService({ now: () => 1_000 });
  const latest = (): DispatchState =>
    states[states.length - 1] ?? { runningSessions: [], unexpectedExits: {} };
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
      if (event === NOTICE_EVENT) notices.push(payload);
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
    'member-registry:registry': {
      get: (memberId: string) => (memberId === 'marvis' ? { startAck: true } : undefined),
      list: () => [],
      register: () => undefined,
    },
  };
  const resources = {
    dataDir: '/data/dispatch',
    pluginDir: '/plugins/dispatch',
    startAckTimeoutMs: 5_000,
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
    commandCount(op) {
      return commands.filter((item) => item['op'] === op).length;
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
    activeSessions() {
      return latest().runningSessions.filter(
        (item) => item.status !== 'closed' && item.status !== 'idle',
      ).length;
    },
    unexpectedExits(taskId) {
      return latest().unexpectedExits?.[taskId] ?? [];
    },
    task(id) {
      return (center.view().tasks as unknown as CenterTask[]).find((item) => item.id === id);
    },
    notices() {
      return notices;
    },
  };
}

/** 起会话还没回话就报 aborted：标题不含起不来那类字眼，只走等回话那条收口路径。 */
function abortedAttention(sessionId: string): Record<string, unknown> {
  return {
    type: ATTENTION_EVENT,
    pluginId: 'member-marvis',
    memberId: 'marvis',
    sessionId,
    round: 1,
    reason: 'aborted',
    title: '成员中断',
    body: '题目没投进去',
    taskComplete: false,
  };
}

describe('派活起会话报 aborted 放名额、意外退出标失联报上级且不自动重派', () => {
  it('等回话时收到 aborted：会话标 closed、名额空出来', async () => {
    const harness = await makeHarness();
    const sessionId = 'm9-abort-release';
    const pending = harness.dispatchRaw({
      taskId: 'abort-release',
      sessionId,
      memberId: 'marvis',
      title: '任务 abort-release',
      text: '把 abort-release 改好',
    });
    await harness.waitCommand('prompt');
    await vi.waitFor(() => expect(harness.task('abort-release')?.status).toBe('claimed'));
    await harness.emit(ACP_STATE_EVENT, { sessionId, memberId: 'marvis', status: 'running' });
    await vi.waitFor(() => expect(harness.activeSessions()).toBe(1));

    await harness.emit(ATTENTION_EVENT, abortedAttention(sessionId));
    await pending;

    expect(harness.running(sessionId)?.status).toBe('closed');
    expect(harness.activeSessions()).toBe(0);
    // 没把同一件事记两笔失败：等回话那条已经收过口。
    expect(harness.task('abort-release')?.claim).toBeNull();
  });

  it('会话意外退出当场标失联并通知上级、释放名额且不自动静默重派', async () => {
    const harness = await makeHarness();
    const sessionId = 'm9-exit-clean';
    const taskId = 'exit-clean';
    const pending = harness.dispatchRaw({
      taskId,
      sessionId,
      memberId: 'marvis',
      title: '任务 exit-clean',
      text: '把 exit-clean 改好',
    });
    await harness.waitCommand('prompt');
    await vi.waitFor(() => expect(harness.task(taskId)?.status).toBe('claimed'), {
      timeout: 5_000,
    });
    // 带对话编号的在跑帧：等回话通过，会话算真起来了。
    await harness.emit(ACP_STATE_EVENT, {
      sessionId,
      memberId: 'marvis',
      status: 'running',
      state: { conversationId: 'conv-exit-1' },
    });
    await pending;
    await vi.waitFor(() => expect(harness.activeSessions()).toBe(1));
    const promptsBeforeExit = harness.commandCount('prompt');
    const startsBeforeExit = harness.commandCount('start');

    // 会话真崩了：按看门狗新规范当场标 lost、记 process_exited、通知上级并释放名额，不自动重派也不攒重试账。
    await harness.emit(ACP_STATE_EVENT, {
      sessionId,
      memberId: 'marvis',
      status: 'closed',
      error: '进程崩了',
    });

    expect(harness.task(taskId)?.status).toBe('lost');
    expect(harness.task(taskId)?.claim).toBeNull();
    expect(harness.running(sessionId)?.status).toBe('closed');
    expect(harness.activeSessions()).toBe(0);
    expect(harness.unexpectedExits(taskId)).toHaveLength(0);
    expect(harness.commandCount('prompt')).toBe(promptsBeforeExit);
    expect(harness.commandCount('start')).toBe(startsBeforeExit);
    const exited = harness.center
      .view()
      .events.filter((item) => item.taskId === taskId && item.kind === 'process_exited');
    expect(exited).toHaveLength(1);
    expect(String(exited[0]?.text ?? '')).toContain('进程崩了');
    expect(
      harness
        .notices()
        .some(
          (item) =>
            item['kind'] === 'dispatch_exit_lost' &&
            item['taskId'] === taskId &&
            typeof item['message'] === 'string' &&
            item['message'].includes('进程崩了'),
        ),
    ).toBe(true);
  });
});
