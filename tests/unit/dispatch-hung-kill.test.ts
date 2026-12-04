import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { killProcessTree } from '../../packages/job-object/index.mjs';
import { createCenterService } from '../../plugins/task-board/center-service.mjs';

const dispatchUrl = new URL('../../plugins/dispatch/server/index.mjs', import.meta.url).href;
const { default: applyDispatch } = (await import(dispatchUrl)) as {
  default: (ctx: unknown, resources: unknown) => Promise<unknown>;
};

const COMMAND_EVENT = 'dispatch/command';
const BOARD_STATE_EVENT = 'task-board/state';
const REGISTRY_FILE = '派活会话登记.json';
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
  await applyDispatch(ctx, resources);
  return {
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

describe('派活卡死按整棵进程树结束', () => {
  it('登记有创建时刻且对得上：整树结束，不对单 pid 发 SIGTERM', async () => {
    const store = new Map<string, string>();
    const center = createCenterService({ now: () => 1_000 });
    seedClaimedTask(center);
    const createdAt = 1_000;
    const table = fakeProcessTable(() => createdAt);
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
      expect(table.killed).toEqual([PID]);
      expect(kill).not.toHaveBeenCalledWith(PID, 'SIGTERM');
      harness.close();
    } finally {
      kill.mockRestore();
    }
  });

  it('登记有创建时刻但对不上（编号被复用）：不杀任何进程', async () => {
    const store = new Map<string, string>();
    const center = createCenterService({ now: () => 1_000 });
    seedClaimedTask(center);
    let createdAt = 1_000;
    const table = fakeProcessTable(() => createdAt);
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
      // 会话起来后编号被别的进程用了：现在读到的创建时刻变了。
      createdAt = 9_999;
      await emitHung(harness, center);
      expect(table.killed).toEqual([]);
      expect(kill).not.toHaveBeenCalled();
      harness.close();
    } finally {
      kill.mockRestore();
    }
  });

  it('登记没有创建时刻（重启后认领的旧登记）：按老办法只结束单个 pid', async () => {
    const store = new Map<string, string>();
    store.set(
      join(DATA_DIR, REGISTRY_FILE),
      JSON.stringify({
        version: 1,
        sessions: [
          {
            taskId: 'keep-task',
            memberId: 'member-a',
            sessionId: 'keep-session',
            pid: PID,
            startedAt: 1_000,
          },
        ],
      }),
    );
    const center = createCenterService({ now: () => 1_000 });
    seedClaimedTask(center);
    const table = fakeProcessTable(() => 1_000);
    const kill = vi.spyOn(process, 'kill').mockImplementation(() => true);
    try {
      const harness = await makeHarness(store, center, table);
      await emitHung(harness, center);
      expect(table.killed).toEqual([]);
      expect(kill).toHaveBeenCalledTimes(1);
      expect(kill).toHaveBeenCalledWith(PID, 'SIGTERM');
      harness.close();
    } finally {
      kill.mockRestore();
    }
  });
});
