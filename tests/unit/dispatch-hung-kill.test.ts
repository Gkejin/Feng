import { describe, expect, it, vi } from 'vitest';
import { killProcessTree } from '../../packages/job-object/index.mjs';
import { createCenterService } from '../../plugins/task-board/center-service.mjs';

const dispatchUrl = new URL('../../plugins/dispatch/server/index.mjs', import.meta.url).href;
const { default: applyDispatch } = (await import(dispatchUrl)) as {
  default: (ctx: unknown, resources: unknown) => Promise<unknown>;
};

const COMMAND_EVENT = 'dispatch/command';
const BOARD_STATE_EVENT = 'task-board/state';
const DATA_DIR = '/data/dispatch';
const PID = 43_211;

type Listener = (payload: Record<string, unknown>) => void | Promise<void>;

async function settle(): Promise<void> {
  await new Promise<void>((resolve) => setTimeout(resolve, 0));
}

interface FakeTable {
  readonly killed: number[];
  creationTimeOf(pid: number): number;
  killTree(pid: number): boolean;
}

function fakeProcessTable(getCreatedAt: () => number): FakeTable {
  const killed: number[] = [];
  return {
    killed,
    creationTimeOf: () => getCreatedAt(),
    killTree(pid) {
      killed.push(pid);
      return true;
    },
  };
}

describe('killProcessTree 核创建时刻再整树结束', () => {
  it('创建时刻对不上就不杀，回原因', () => {
    const table = fakeProcessTable(() => 9_999);
    const result = killProcessTree(PID, { createdAt: 1_000, processTable: table });
    expect(result.killed).toBe(false);
    expect(result.reason).toContain('复用');
    expect(table.killed).toEqual([]);
  });

  it('创建时刻对得上就整棵结束', () => {
    const table = fakeProcessTable(() => 1_000);
    const result = killProcessTree(PID, { createdAt: 1_000, processTable: table });
    expect(result.killed).toBe(true);
    expect(result.reason).toBe('');
    expect(table.killed).toEqual([PID]);
  });
});

/** 假进程表 + 最小 ctx/resources：和派活单测同一套接法。 */
async function makeHarness(
  store: Map<string, string>,
  center: ReturnType<typeof createCenterService>,
  table: FakeTable,
) {
  const listeners = new Map<string, Listener[]>();
  const cleanups: (() => void)[] = [];
  const ctx: Record<string, unknown> = {
    emit(...args: unknown[]): void {
      void args;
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
    'member-registry:registry': { get: () => undefined, list: () => [], register: () => undefined },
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
    processTable: table,
  };
  const notices: { kind: string; message: string }[] = [];
  const originalEmit = ctx['emit'] as (...args: unknown[]) => void;
  ctx['emit'] = (...args: unknown[]) => {
    if (args[0] === 'dispatch/notice') {
      const payload = args[1] as Record<string, unknown> | undefined;
      notices.push({ kind: String(payload?.['kind']), message: String(payload?.['message']) });
    }
    return originalEmit(...args);
  };
  await applyDispatch(ctx, resources);
  return {
    notices,
    async dispatch(payload: Record<string, unknown>) {
      for (const handler of [...(listeners.get(COMMAND_EVENT) ?? [])]) {
        await handler({ op: 'dispatch', ...payload });
      }
      await settle();
    },
    async emit(event: string, payload: Record<string, unknown>) {
      for (const handler of [...(listeners.get(event) ?? [])]) {
        await handler(payload);
      }
      await settle();
    },
    close() {
      for (const stop of cleanups.splice(0)) stop();
    },
  };
}

function seedClaimedTask(center: ReturnType<typeof createCenterService>): void {
  center.publish(
    { role: 'scheduler' },
    {
      id: 'keep-task',
      title: '任务 keep',
      goal: '把 keep 改好',
      readOnly: false,
      writeScope: ['*'],
      steps: ['按任务卡做'],
      verify: '跑单测',
    },
  );
  center.claim(
    { role: 'dispatcher' },
    { taskId: 'keep-task', memberId: 'member-a', sessionId: 'keep-session' },
  );
}

async function emitHung(
  harness: {
    emit(event: string, payload: Record<string, unknown>): Promise<void>;
  },
  center: ReturnType<typeof createCenterService>,
): Promise<void> {
  const view = center.view();
  await harness.emit(BOARD_STATE_EVENT, {
    pluginId: 'task-board',
    state: {
      center: {
        ...view,
        events: [
          ...view.events,
          {
            taskId: 'keep-task',
            actor: '系统',
            kind: 'hung',
            text: '90 秒没报平安，疑似卡死',
            at: 2_000,
          },
        ],
      },
      tasks: [],
    },
  });
}

describe('看门狗预警只报上级，不擅杀进程树', () => {
  it('hung 事件：不杀进程、不动任务状态，只把预警推给上级并写进任务中心', async () => {
    const store = new Map<string, string>();
    const center = createCenterService({ now: () => 1_000 });
    seedClaimedTask(center);
    const table = fakeProcessTable(() => 1_000);
    const kill = vi.spyOn(process, 'kill').mockImplementation(() => true);
    try {
      const harness = await makeHarness(store, center, table);
      await harness.dispatch({
        taskId: 'keep-task',
        sessionId: 'keep-session',
        memberId: 'member-a',
        title: '任务 keep',
        text: '把 keep 改好',
        pid: PID,
      });
      await emitHung(harness, center);
      // 看得见的结果：进程一个没杀，任务还是 claimed，任务中心记下了 watchAlert，通知推给上级。
      expect(table.killed).toEqual([]);
      expect(kill).not.toHaveBeenCalledWith(PID, 'SIGTERM');
      const task = (
        center.view().tasks as unknown as {
          id: string;
          status: string;
          claim?: { watchAlert?: { kind: string } };
        }[]
      ).find((item) => item.id === 'keep-task');
      expect(task?.status).toBe('claimed');
      expect(task?.claim?.watchAlert?.kind).toBe('hung');
      expect(harness.notices.map((item) => item.kind)).toContain('watch_alert');
      expect(
        harness.notices.some(
          (item) =>
            item.kind === 'watch_alert' && item.message.includes('会话和工作副本都原样留着'),
        ),
      ).toBe(true);
      harness.close();
    } finally {
      kill.mockRestore();
    }
  });

  it('watch_alert 事件：同样只推通知、不杀进程', async () => {
    const store = new Map<string, string>();
    const center = createCenterService({ now: () => 1_000 });
    seedClaimedTask(center);
    const table = fakeProcessTable(() => 1_000);
    const kill = vi.spyOn(process, 'kill').mockImplementation(() => true);
    try {
      const harness = await makeHarness(store, center, table);
      await harness.dispatch({
        taskId: 'keep-task',
        sessionId: 'keep-session',
        memberId: 'member-a',
        title: '任务 keep',
        text: '把 keep 改好',
        pid: PID,
      });
      await harness.emit(BOARD_STATE_EVENT, {
        pluginId: 'task-board',
        state: {
          center: {
            ...center.view(),
            events: [{ taskId: 'keep-task', kind: 'watch_alert', text: '预警', at: 2_000 }],
          },
          tasks: [],
        },
      });
      expect(table.killed).toEqual([]);
      expect(kill).not.toHaveBeenCalled();
      expect(harness.notices.some((item) => item.kind === 'watch_alert')).toBe(true);
      harness.close();
    } finally {
      kill.mockRestore();
    }
  });

  it('上级下达 stop_session 才受控停会话：按 requeue 放回、默认保留工作副本', async () => {
    const store = new Map<string, string>();
    const center = createCenterService({ now: () => 1_000 });
    seedClaimedTask(center);
    const table = fakeProcessTable(() => 1_000);
    const kill = vi.spyOn(process, 'kill').mockImplementation(() => true);
    try {
      const harness = await makeHarness(store, center, table);
      await harness.dispatch({
        taskId: 'keep-task',
        sessionId: 'keep-session',
        memberId: 'member-a',
        title: '任务 keep',
        text: '把 keep 改好',
        pid: PID,
      });
      center.watchDecision(
        { role: 'scheduler' },
        { taskId: 'keep-task', decision: 'stop_session', requeue: true },
      );
      const view = center.view();
      await harness.emit(BOARD_STATE_EVENT, {
        pluginId: 'task-board',
        state: {
          center: {
            ...view,
            tasks: (view.tasks as unknown[]).map((item) => {
              const task = item as Record<string, unknown>;
              return {
                ...task,
                claim: { ...(task['claim'] as Record<string, unknown>), sessionId: 'keep-session' },
              };
            }),
          },
          tasks: [],
        },
      });
      // 看得见的结果：只有上级下令才整树停；任务被放回队里（status=open）；副本保留（通知里写明）。
      expect(table.killed).toEqual([PID]);
      expect(kill).not.toHaveBeenCalledWith(PID, 'SIGTERM');
      const task = (center.view().tasks as unknown as { id: string; status: string }[]).find(
        (item) => item.id === 'keep-task',
      );
      expect(task?.status).toBe('open');
      expect(
        harness.notices.some(
          (item) => item.kind === 'watch_decision_stop' && item.message.includes('工作副本保留'),
        ),
      ).toBe(true);
      harness.close();
    } finally {
      kill.mockRestore();
    }
  });
});
