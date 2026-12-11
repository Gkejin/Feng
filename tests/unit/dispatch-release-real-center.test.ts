// 覆盖：plugins/dispatch/server/index.mjs、plugins/dispatch/server/run-commands.mjs、plugins/dispatch/session-registry.mjs
import { describe, expect, it } from 'vitest';
import { createCenterService } from '../../plugins/task-board/center-service.mjs';

const dispatchUrl = new URL('../../plugins/dispatch/server/index.mjs', import.meta.url).href;
const { default: applyDispatch } = (await import(dispatchUrl)) as {
  default: (ctx: unknown, resources: unknown) => Promise<unknown>;
};

const DATA_DIR = '/data/dispatch-release-real-center';
const COMMAND_EVENT = 'dispatch/command';
const BOARD_STATE_EVENT = 'task-board/state';
const ACP_STATE_EVENT = 'acp/state';
const ACP_COMMAND_EVENT = 'acp/command';
const DISPATCH_STATE_EVENT = 'dispatch/state';

type Rpc = Record<string, unknown>;
type Listener = (payload: Rpc) => void | Promise<void>;

function isRecord(value: unknown): value is Rpc {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

async function settle(): Promise<void> {
  await new Promise<void>((resolve) => setTimeout(resolve, 0));
}

interface Harness {
  readonly center: ReturnType<typeof createCenterService>;
  dispatch(payload: Rpc): Promise<void>;
  emit(event: string, payload: Rpc): Promise<void>;
  state(): Rpc;
  starts(): string[];
  deferredIds(): string[];
  close(): void;
}

/**
 * 真任务中心：不注入假状态，派活经 ctx 拿到的是 createCenterService 起的那份，
 * 中心里的状态、领取记录、交回全走它自己的状态机。
 */
async function makeHarness(): Promise<Harness> {
  const listeners = new Map<string, Listener[]>();
  const states: Rpc[] = [];
  const starts: string[] = [];
  const cleanups: (() => void)[] = [];
  const store = new Map<string, string>();
  const center = createCenterService({ now: () => Date.now(), backgroundTasks: false });
  const ctx: Rpc = {
    emit(event: string, payload: Rpc): void {
      if (event === DISPATCH_STATE_EVENT && isRecord(payload['state'])) {
        states.push(payload['state']);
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
    pidIsAlive: () => true,
  };
  await applyDispatch(ctx, resources);
  const latest = (): Rpc => states.at(-1) ?? {};
  return {
    center,
    async dispatch(payload) {
      for (const handler of [...(listeners.get(COMMAND_EVENT) ?? [])]) {
        await handler({ op: 'dispatch', ...payload });
      }
      await settle();
    },
    async emit(event, payload) {
      for (const handler of [...(listeners.get(event) ?? [])]) await handler(payload);
      await settle();
    },
    state: latest,
    starts: () => starts,
    deferredIds() {
      const ids = latest()['deferredTaskIds'];
      return Array.isArray(ids) ? ids.filter((id): id is string => typeof id === 'string') : [];
    },
    close() {
      for (const stop of cleanups.splice(0)) stop();
    },
  };
}

/** 设成员上限 1：名额经外壳命令交来，和线上一致（Antigravity 只能同时跑一条）。 */
async function limitOne(h: Harness, memberId = 'antigravity'): Promise<void> {
  await h.emit(COMMAND_EVENT, {
    op: 'memberQuota',
    quota: { members: { [memberId]: { limit: 1, rest: null } }, duty: {} },
  });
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

/** 任务中心状态帧：旧任务队列里那件照旧写着 queued（12-11 07:55 的现场就是这样）。 */
function boardFrame(oldQueueTasks: Rpc[]): Rpc {
  return {
    pluginId: 'task-board',
    state: { center: { tasks: [], events: [] }, tasks: oldQueueTasks },
  };
}

describe('上一件交回待验收：名额当场让出，同一成员排着的下一件马上起会话', () => {
  it('旧队列还写着 queued，会话照样让位，被延后的派活马上补派', async () => {
    const h = await makeHarness();
    await limitOne(h);

    // t2116 派给 Antigravity，会话报到在跑，占着唯一的名额。
    await dispatchOne(h, 't2116');
    expect(h.starts()).toContain('m9-t2116');
    await h.emit(ACP_STATE_EVENT, {
      sessionId: 'm9-t2116',
      memberId: 'antigravity',
      status: 'running',
    });

    // 同一成员再派 t2121：名额满，只能排进待派队列。
    await dispatchOne(h, 't2121');
    expect(h.starts()).not.toContain('m9-t2121');
    expect(h.deferredIds()).toContain('t2121');

    // 成员交回 t2116：任务中心那件转「待验收」，旧任务队列里还是 queued。
    const submitted = h.center.submit(
      { role: 'dispatcher' },
      { taskId: 't2116', changedFiles: [], summary: '改好了' },
    );
    expect(submitted.ok).toBe(true);
    expect(h.center.lightView().find((row) => row.id === 't2116')?.status).toBe('submitted');

    await h.emit(
      BOARD_STATE_EVENT,
      boardFrame([{ id: 't2116', title: '任务 t2116', status: 'queued' }]),
    );

    // 名额让出来：m9-t2116 标关，排着的 t2121 这一拍就起会话，不再等 90 秒。
    const running = (h.state()['runningSessions'] as Rpc[] | undefined) ?? [];
    expect(running.find((row) => row['sessionId'] === 'm9-t2116')?.['status']).toBe('closed');
    expect(h.starts()).toContain('m9-t2121');
    expect(h.deferredIds()).not.toContain('t2121');
    h.close();
  });

  it('中心里这件还在做：会话不许让位，排着的活继续排着', async () => {
    const h = await makeHarness();
    await limitOne(h);
    await dispatchOne(h, 't2130');
    await h.emit(ACP_STATE_EVENT, {
      sessionId: 'm9-t2130',
      memberId: 'antigravity',
      status: 'running',
    });
    await dispatchOne(h, 't2131');
    expect(h.deferredIds()).toContain('t2131');

    await h.emit(BOARD_STATE_EVENT, boardFrame([]));

    const running = (h.state()['runningSessions'] as Rpc[] | undefined) ?? [];
    expect(running.find((row) => row['sessionId'] === 'm9-t2130')?.['status']).not.toBe('closed');
    expect(h.starts()).not.toContain('m9-t2131');
    expect(h.deferredIds()).toContain('t2131');
    h.close();
  });
});
