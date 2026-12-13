// 覆盖：plugins/dispatch 任务中心失联/卡住/放回队里时会话标关放名额，装载收口与队列收口
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { createCenterService } from '../../plugins/task-board/center-service.mjs';

const dispatchUrl = new URL('../../plugins/dispatch/server/index.mjs', import.meta.url).href;
const { default: applyDispatch } = (await import(dispatchUrl)) as {
  default: (ctx: unknown, resources: unknown) => Promise<unknown>;
};

const DATA_DIR = '/data/dispatch';
const REGISTRY_FILE = '派活会话登记.json';
const COMMAND_EVENT = 'dispatch/command';
const BOARD_STATE_EVENT = 'task-board/state';
const ACP_STATE_EVENT = 'acp/state';
const ACP_COMMAND_EVENT = 'acp/command';
const DISPATCH_STATE_EVENT = 'dispatch/state';

type Listener = (payload: Record<string, unknown>) => void | Promise<void>;

interface Harness {
  readonly store: Map<string, string>;
  dispatch(payload: Record<string, unknown>): Promise<void>;
  emit(event: string, payload: Record<string, unknown>): Promise<void>;
  state(): Record<string, unknown>;
  registry(): Record<string, unknown>[];
  starts(): string[];
  close(): void;
}

async function settle(): Promise<void> {
  await new Promise<void>((resolve) => setTimeout(resolve, 0));
}

function registryOf(store: Map<string, string>): Record<string, unknown>[] {
  const raw = store.get(join(DATA_DIR, REGISTRY_FILE));
  if (raw === undefined) return [];
  const data = JSON.parse(raw) as { sessions?: Record<string, unknown>[] };
  return Array.isArray(data.sessions) ? data.sessions : [];
}

async function makeHarness(
  seed: Record<string, unknown>[] = [],
  pidAlive: (pid: number) => boolean = () => true,
): Promise<Harness> {
  const store = new Map<string, string>();
  if (seed.length > 0) {
    store.set(join(DATA_DIR, REGISTRY_FILE), JSON.stringify({ version: 1, sessions: seed }));
  }
  const listeners = new Map<string, Listener[]>();
  const states: Record<string, unknown>[] = [];
  const starts: string[] = [];
  const cleanups: (() => void)[] = [];
  const center = createCenterService({ now: () => 1_000 });
  const ctx: Record<string, unknown> = {
    emit(event: string, payload: Record<string, unknown>): void {
      if (
        event === DISPATCH_STATE_EVENT &&
        typeof payload['state'] === 'object' &&
        payload['state'] !== null
      ) {
        states.push(payload['state'] as Record<string, unknown>);
      }
      if (event === ACP_COMMAND_EVENT && payload['op'] === 'start') {
        starts.push(String(payload['sessionId']));
      }
      for (const handler of [...(listeners.get(event) ?? [])]) void handler(payload);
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
        const handle = globalThis.setTimeout(run, Math.min(ms, 60_000));
        handle.unref?.();
        return { dispose: () => globalThis.clearTimeout(handle) };
      },
    },
    pidIsAlive: pidAlive,
  };
  await applyDispatch(ctx, resources);
  return {
    store,
    async dispatch(payload) {
      for (const handler of [...(listeners.get(COMMAND_EVENT) ?? [])]) {
        await handler({ op: 'dispatch', ...payload });
      }
      await settle();
    },
    async emit(event, payload) {
      for (const handler of [...(listeners.get(event) ?? [])]) {
        await handler(payload);
      }
      await settle();
    },
    state() {
      return states.at(-1) ?? {};
    },
    registry() {
      return registryOf(store);
    },
    starts() {
      return starts;
    },
    close() {
      for (const stop of cleanups.splice(0)) stop();
    },
  };
}

/** 设成员上限 1：名额经外壳命令交来，和线上一致。 */
async function limitOne(h: Harness, memberId = 'antigravity'): Promise<void> {
  await h.emit(COMMAND_EVENT, {
    op: 'memberQuota',
    quota: { members: { [memberId]: { limit: 1, rest: null } }, duty: {} },
  });
}

function runningOf(h: Harness): Record<string, unknown>[] {
  const rows = h.state()['runningSessions'];
  return Array.isArray(rows) ? (rows as Record<string, unknown>[]) : [];
}

function boardState(events: Record<string, unknown>[], tasks: Record<string, unknown>[] = []) {
  return {
    pluginId: 'task-board',
    state: { center: { tasks, events }, tasks: [] },
  };
}

async function dispatchOne(h: Harness, taskId: string, memberId = 'antigravity'): Promise<void> {
  await h.dispatch({
    taskId,
    sessionId: `m9-${taskId}`,
    memberId,
    title: `任务 ${taskId}`,
    text: `把 ${taskId} 改好`,
  });
}

describe('任务中心判失联/卡住/放回队里：派活会话跟着标关、名额空出', () => {
  it('判失联后会话标 closed、名额当场空出，再派一件不排队', async () => {
    const h = await makeHarness();
    await limitOne(h);
    await dispatchOne(h, 't1');
    await h.emit(ACP_STATE_EVENT, {
      sessionId: 'm9-t1',
      memberId: 'antigravity',
      status: 'running',
    });
    expect(h.registry().find((row) => row['sessionId'] === 'm9-t1')?.['status']).toBeUndefined();
    expect(runningOf(h).find((row) => row['sessionId'] === 'm9-t1')?.['status']).not.toBe('closed');

    // 任务中心判失联并放回队里：状态帧带 lost 事件，任务已不在做。
    await h.emit(
      BOARD_STATE_EVENT,
      boardState(
        [{ kind: 'lost', taskId: 't1', at: 2_000 }],
        [{ id: 't1', status: 'open', claim: null }],
      ),
    );

    expect(h.registry().find((row) => row['sessionId'] === 'm9-t1')?.['status']).toBe('closed');
    expect(runningOf(h).find((row) => row['sessionId'] === 'm9-t1')?.['status']).toBe('closed');

    await dispatchOne(h, 't2');
    expect(h.starts()).toContain('m9-t2');
    expect((h.state()['deferredTaskIds'] as string[] | undefined) ?? []).not.toContain('t2');
    h.close();
  });

  it('放回队里、标卡住同样把同任务编号的会话标关', async () => {
    const h = await makeHarness();
    await limitOne(h);
    await dispatchOne(h, 't3');
    await h.emit(ACP_STATE_EVENT, {
      sessionId: 'm9-t3',
      memberId: 'antigravity',
      status: 'running',
    });
    await h.emit(
      BOARD_STATE_EVENT,
      boardState(
        [{ kind: 'requeued', taskId: 't3', at: 2_000 }],
        [{ id: 't3', status: 'open', claim: null }],
      ),
    );
    expect(h.registry().find((row) => row['sessionId'] === 'm9-t3')?.['status']).toBe('closed');
    expect(runningOf(h).find((row) => row['sessionId'] === 'm9-t3')?.['status']).toBe('closed');
    h.close();
  });

  it('装载时没标关、pid 为 0 或进程不在的登记标 closed，不再占名额', async () => {
    const h = await makeHarness(
      [{ taskId: 't9', memberId: 'antigravity', sessionId: 'm9-t9', pid: 0, startedAt: 1_000 }],
      () => false,
    );
    // 派活已装载：残留登记当场收口并落盘。
    expect(h.registry().find((row) => row['sessionId'] === 'm9-t9')?.['status']).toBe('closed');
    expect(
      runningOf(h).some((row) => row['sessionId'] === 'm9-t9' && row['status'] !== 'closed'),
    ).toBe(false);
    await limitOne(h);
    await dispatchOne(h, 't10');
    expect(h.starts()).toContain('m9-t10');
    expect((h.state()['deferredTaskIds'] as string[] | undefined) ?? []).not.toContain('t10');
    h.close();
  });
});

describe('进程真意外退出：只报上级，不擅自重派、不标脏', () => {
  it('process_exited 上报后任务标失联，派活发通知，不自动再起会话', async () => {
    const h = await makeHarness();
    await limitOne(h);
    await dispatchOne(h, 't-lost-proc');
    await h.emit(ACP_STATE_EVENT, {
      sessionId: 'm9-t-lost-proc',
      memberId: 'antigravity',
      status: 'running',
    });
    // 任务中心收到进程退出报告：任务标 lost，派活不自己重派。
    await h.emit(BOARD_STATE_EVENT, {
      pluginId: 'task-board',
      state: {
        center: {
          tasks: [{ id: 't-lost-proc', status: 'lost', claim: null }],
          events: [
            { kind: 'process_exited', taskId: 't-lost-proc', text: '会话进程退出', at: 2_000 },
          ],
        },
        tasks: [],
      },
    });
    const task = (h.state()['queuedTasks'] as string[] | undefined) ?? [];
    expect(task).not.toContain('t-lost-proc');
    // 没有擅自重派：没有多起一个会话。
    expect(h.starts().filter((id) => id === 'm9-t-lost-proc')).toHaveLength(1);
    h.close();
  });
});

describe('m9 队列收口', () => {
  it('同一件重复派只留一条', async () => {
    const h = await makeHarness();
    await h.emit(BOARD_STATE_EVENT, {
      pluginId: 'task-board',
      state: {
        center: { tasks: [], events: [] },
        tasks: [
          { id: 't5', status: 'queued' },
          { id: 't5', status: 'queued' },
          { id: 't6', status: 'queued' },
        ],
      },
    });
    expect(h.state()['queuedTasks']).toEqual(['t5', 't6']);
    h.close();
  });

  it('任务中心已通过、作废的件从待派队列去掉', async () => {
    const h = await makeHarness();
    await limitOne(h);
    await dispatchOne(h, 't7');
    await h.emit(ACP_STATE_EVENT, {
      sessionId: 'm9-t7',
      memberId: 'antigravity',
      status: 'running',
    });
    await dispatchOne(h, 't8');
    expect((h.state()['deferredTaskIds'] as string[] | undefined) ?? []).toContain('t8');
    // t8 在任务中心已通过，但没出现在旧任务队列里：按中心在册状态撤掉待派记录。
    await h.emit(
      BOARD_STATE_EVENT,
      boardState([], [{ id: 't8', status: 'accepted', claim: null }]),
    );
    expect((h.state()['deferredTaskIds'] as string[] | undefined) ?? []).not.toContain('t8');
    h.close();
  });

  it('名额空出时队列里排着的按顺序派出', async () => {
    const h = await makeHarness();
    await limitOne(h);
    await dispatchOne(h, 't11');
    await h.emit(ACP_STATE_EVENT, {
      sessionId: 'm9-t11',
      memberId: 'antigravity',
      status: 'running',
    });
    await dispatchOne(h, 't12');
    await dispatchOne(h, 't13');
    expect(h.starts().slice(0, 2)).toEqual(['m9-t11']);
    expect((h.state()['deferredTaskIds'] as string[] | undefined) ?? []).toEqual(['t12', 't13']);
    await h.emit(
      BOARD_STATE_EVENT,
      boardState(
        [{ kind: 'lost', taskId: 't11', at: 2_000 }],
        [{ id: 't11', status: 'open', claim: null }],
      ),
    );
    expect(h.starts()).toEqual(['m9-t11', 'm9-t12', 'm9-t13']);
    // 补一帧空状态，让补派后的待派表发出来再核对。
    await h.emit(BOARD_STATE_EVENT, boardState([], []));
    expect((h.state()['deferredTaskIds'] as string[] | undefined) ?? []).toEqual([]);
    h.close();
  });
});
