import { describe, expect, it } from 'vitest';
import { createCenterService } from '../../plugins/task-board/center-service.mjs';

const dispatchUrl = new URL('../../plugins/dispatch/server/index.mjs', import.meta.url).href;
const { default: applyDispatch } = (await import(dispatchUrl)) as {
  default: (ctx: unknown, resources: unknown) => Promise<unknown>;
};

// 这份 .mjs 没有类型声明，按别的派活单测一样走动态引入，别让 tsc 撞 TS7016。
const registryUrl = new URL('../../plugins/dispatch/session-registry.mjs', import.meta.url).href;
interface RunningRow {
  sessionId: string;
  memberId: string;
  status?: string;
}

const { closeOrphanRunningSessions } = (await import(registryUrl)) as {
  closeOrphanRunningSessions: (options: {
    runningSessions: RunningRow[];
    registry: Record<string, unknown>[];
    taskFinished: (taskId: string) => boolean;
  }) => string[];
};

const ACP_STATE_EVENT = 'acp/state';
const BOARD_STATE_EVENT = 'task-board/state';
const DISPATCH_STATE_EVENT = 'dispatch/state';
const DATA_DIR = '/data/dispatch';

/** 登记里已经有一条：这条会话不该被孤儿行那条路收掉。 */
const REGISTRY = [
  { taskId: 't900', memberId: 'marvis', sessionId: 'm9-t900', pid: 0, startedAt: 1 },
];

const FINISHED = new Set(['accepted', 'cancelled']);

/** 调用方注入的判定：任务已验收、已作废，或任务中心查不到这件，都算已经结束。 */
function taskFinishedBy(statuses: Record<string, string>) {
  return (taskId: string) => {
    const status = statuses[taskId];
    return status === undefined || FINISHED.has(status);
  };
}

function rowOf(sessionId: string, memberId = 'marvis', status?: string): RunningRow {
  return { sessionId, memberId, ...(status === undefined ? {} : { status }) };
}

describe('在跑表里的孤儿会话', () => {
  it('不在登记里、任务已验收的行关掉，返回被关的会话编号', () => {
    const runningSessions = [rowOf('m9-t525')];

    const closed = closeOrphanRunningSessions({
      runningSessions,
      registry: REGISTRY,
      taskFinished: taskFinishedBy({ t525: 'accepted' }),
    });

    expect(closed).toEqual(['m9-t525']);
    expect(runningSessions[0]?.status).toBe('closed');
  });

  it('任务中心查不到这件的也关掉', () => {
    const runningSessions = [rowOf('m9-t999')];

    const closed = closeOrphanRunningSessions({
      runningSessions,
      registry: [],
      taskFinished: taskFinishedBy({}),
    });

    expect(closed).toEqual(['m9-t999']);
    expect(runningSessions[0]?.status).toBe('closed');
  });

  it('登记里有的行不动', () => {
    const runningSessions = [rowOf('m9-t900')];

    const closed = closeOrphanRunningSessions({
      runningSessions,
      registry: REGISTRY,
      taskFinished: taskFinishedBy({ t900: 'accepted' }),
    });

    expect(closed).toEqual([]);
    expect(runningSessions[0]?.status).toBeUndefined();
  });

  it('任务还在做的孤儿行不动', () => {
    const runningSessions = [rowOf('m9-t545')];

    const closed = closeOrphanRunningSessions({
      runningSessions,
      registry: REGISTRY,
      taskFinished: taskFinishedBy({ t545: 'claimed' }),
    });

    expect(closed).toEqual([]);
    expect(runningSessions[0]?.status).toBeUndefined();
  });

  it('已经 closed 的行不重复关', () => {
    const runningSessions = [rowOf('m9-t525', 'marvis', 'closed')];

    const closed = closeOrphanRunningSessions({
      runningSessions,
      registry: REGISTRY,
      taskFinished: taskFinishedBy({ t525: 'accepted' }),
    });

    expect(closed).toEqual([]);
    expect(runningSessions[0]?.status).toBe('closed');
  });
});

type Listener = (payload: Record<string, unknown>) => void | Promise<void>;

interface HarnessEvent {
  readonly event: string;
  readonly payload: Record<string, unknown>;
}

interface Harness {
  readonly events: HarnessEvent[];
  emit(event: string, payload: Record<string, unknown>): Promise<void>;
  runningSessions(): Record<string, unknown>[];
  close(): void;
}

async function settle(): Promise<void> {
  await new Promise<void>((resolve) => setTimeout(resolve, 0));
}

/** 只搭派活要用的那几样：发事件、收状态帧、存文件、问活。 */
async function makeHarness(center: ReturnType<typeof createCenterService>): Promise<Harness> {
  const listeners = new Map<string, Listener[]>();
  const events: HarnessEvent[] = [];
  const cleanups: (() => void)[] = [];
  const store = new Map<string, string>();
  const ctx: Record<string, unknown> = {
    emit(event: string, payload: Record<string, unknown>): void {
      events.push({ event, payload });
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
      const stop = run();
      if (typeof stop === 'function') cleanups.push(stop);
      return () => undefined;
    },
    fs() {
      return {
        readText(path: string): Promise<string> {
          return Promise.resolve(store.get(path) ?? '');
        },
        writeTextAtomic(path: string, text: string): Promise<void> {
          store.set(path, text);
          return Promise.resolve();
        },
      };
    },
    'settings:service': { all: () => ({ values: {} as Record<string, unknown> }) },
    'task-board:center': center,
  };
  const resources = {
    dataDir: DATA_DIR,
    pluginDir: '/plugins/dispatch',
    timer: {
      setInterval: () => ({ dispose: () => undefined }),
      setTimeout: (run: () => void, ms: number) => {
        const handle = globalThis.setTimeout(run, ms);
        return { dispose: () => globalThis.clearTimeout(handle) };
      },
    },
    pidIsAlive: () => true,
    sessionProbeTimeoutMs: 20,
  };
  await applyDispatch(ctx, resources);
  return {
    events,
    async emit(event, payload) {
      for (const handler of [...(listeners.get(event) ?? [])]) {
        await handler(payload);
      }
      await settle();
    },
    runningSessions() {
      const snapshot = events.filter((item) => item.event === DISPATCH_STATE_EVENT).at(-1)?.payload[
        'state'
      ];
      const sessions =
        snapshot !== undefined && typeof snapshot === 'object' && snapshot !== null
          ? (snapshot as Record<string, unknown>)['runningSessions']
          : [];
      return Array.isArray(sessions) ? (sessions as Record<string, unknown>[]) : [];
    },
    close() {
      for (const stop of cleanups.splice(0)) stop();
    },
  };
}

describe('上级 stop_session 指令才受控停会话', () => {
  it('没收到 stop_session 时：watch_decision 事件不杀进程、不改任务状态', async () => {
    const center = createCenterService({ now: () => 1_000 });
    center.publish(
      { role: 'scheduler' },
      {
        id: 'keep-alive',
        title: '留着别动',
        goal: '测试',
        readOnly: false,
        writeScope: ['*'],
        steps: ['按任务卡做'],
        verify: '跑单测',
      },
    );
    center.claim(
      { role: 'dispatcher' },
      { taskId: 'keep-alive', memberId: 'marvis', sessionId: 'm9-keep-alive' },
    );
    const harness = await makeHarness(center);
    await harness.emit(BOARD_STATE_EVENT, {
      pluginId: 'task-board',
      state: {
        center: {
          ...center.view(),
          events: [
            {
              taskId: 'keep-alive',
              kind: 'watch_decision',
              text: '继续做',
              at: 2_000,
            },
          ],
        },
        tasks: [],
      },
    });
    // 没有 stop_session 指令：不发受控停会话通知、不碰会话。
    const stops = harness.events.filter(
      (item) =>
        item.event === 'dispatch/notice' &&
        (item.payload['kind'] as string) === 'watch_decision_stop',
    );
    expect(stops).toHaveLength(0);
    harness.close();
  });
});

describe('对账时收掉孤儿会话', () => {
  it('登记一条都没收也不再早退：任务已验收的孤儿行当场置 closed', async () => {
    const center = createCenterService({ now: () => 1_000 });
    center.publish(
      { role: 'scheduler' },
      {
        id: 't525',
        title: '查 Marvis',
        goal: '查清 Marvis 会话为什么没关',
        readOnly: false,
        writeScope: ['*'],
        steps: ['按任务卡做'],
        verify: '跑单测',
      },
    );
    center.claim(
      { role: 'dispatcher' },
      { taskId: 't525', memberId: 'marvis', sessionId: 'm9-t525' },
    );
    center.submit({ role: 'dispatcher' }, { taskId: 't525', summary: '做完了', changedFiles: [] });
    center.accept({ role: 'scheduler' }, { taskId: 't525' });
    expect(
      (center.view().tasks as unknown as { id: string; status: string }[]).find(
        (item) => item.id === 't525',
      )?.status,
    ).toBe('accepted');

    const harness = await makeHarness(center);
    // 这条会话只在在跑表里，登记里没有它（12-04 的消息就是在没有登记那段代码时开的）。
    await harness.emit(ACP_STATE_EVENT, {
      sessionId: 'm9-t525',
      memberId: 'marvis',
      status: 'running',
    });
    expect(harness.runningSessions()).toEqual([expect.objectContaining({ sessionId: 'm9-t525' })]);

    await harness.emit(BOARD_STATE_EVENT, {
      pluginId: 'task-board',
      state: { center: center.view(), tasks: [] },
    });

    expect(harness.runningSessions()).toEqual([
      expect.objectContaining({ sessionId: 'm9-t525', status: 'closed' }),
    ]);
    harness.close();
  });
});
