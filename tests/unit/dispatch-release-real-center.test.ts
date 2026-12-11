// 覆盖：plugins/dispatch/server/index.mjs、plugins/dispatch/server/run-commands.mjs、plugins/dispatch/session-registry.mjs
import { describe, expect, it, vi } from 'vitest';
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

/** 这个用例换了假时钟没有：换了就照假时钟把 0 毫秒的收尾排掉，不再等真时间。 */
let fakeClock = false;

async function settle(): Promise<void> {
  if (fakeClock) {
    await vi.advanceTimersByTimeAsync(0);
    return;
  }
  await new Promise<void>((resolve) => setTimeout(resolve, 0));
}

interface Harness {
  readonly center: ReturnType<typeof createCenterService>;
  dispatch(payload: Rpc): Promise<void>;
  emit(event: string, payload: Rpc): Promise<void>;
  state(): Rpc;
  starts(): string[];
  acpOps(): Rpc[];
  deferredIds(): string[];
  close(): void;
}

interface HarnessOptions {
  /** 派活那一刻取不到任务中心：镜像回 null，会话照起、中心里没有这件（t2146）。 */
  centerUnavailable?: () => boolean;
  /** 起会话第一段到点核对的毫秒数，默认 60 秒；第二段照规格等满 120 秒。 */
  startConfirmMs?: number;
}

/**
 * 真任务中心：不注入假状态，派活经 ctx 拿到的是 createCenterService 起的那份，
 * 中心里的状态、领取记录、交回全走它自己的状态机。
 */
async function makeHarness(options: HarnessOptions = {}): Promise<Harness> {
  const listeners = new Map<string, Listener[]>();
  const states: Rpc[] = [];
  const starts: string[] = [];
  const acpOps: Rpc[] = [];
  const cleanups: (() => void)[] = [];
  const store = new Map<string, string>();
  const center = createCenterService({ now: () => Date.now(), backgroundTasks: false });
  const ctx: Rpc = {
    emit(event: string, payload: Rpc): void {
      if (event === DISPATCH_STATE_EVENT && isRecord(payload['state'])) {
        states.push(payload['state']);
      }
      if (event === ACP_COMMAND_EVENT) {
        acpOps.push({ op: payload['op'], sessionId: payload['sessionId'] });
        if (payload['op'] === 'start') starts.push(String(payload['sessionId']));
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
    // 中心暂时不可用那一下：ctx 里根本取不到任务中心（mirror 那边就回 null），
    // 派活照样起会话，其余时候照真中心走。
    get 'task-board:center'() {
      return options.centerUnavailable?.() === true ? undefined : center;
    },
    'member-registry:registry': { get: () => undefined, list: () => [], register: () => undefined },
  };
  const resources = {
    dataDir: DATA_DIR,
    pluginDir: '/plugins/dispatch',
    ...(options.startConfirmMs === undefined
      ? {}
      : { dispatchStartConfirmMs: options.startConfirmMs }),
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
    acpOps: () => acpOps,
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
  // 派活自己起的会话：dispatch_task 不点名会话号，由 run-commands.mjs 生成 m9-<任务号>。
  await h.dispatch({
    taskId,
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

/** 在跑表里这一条现在是什么状态。 */
function runningStatusOf(h: Harness, sessionId: string): string {
  const running = (h.state()['runningSessions'] as Rpc[] | undefined) ?? [];
  const status = running.find((row) => row['sessionId'] === sessionId)?.['status'];
  return typeof status === 'string' ? status : '';
}

/** 派活让这条会话关掉的次数（发给会话的 acp close 命令）。 */
function closeCountOf(h: Harness, sessionId: string): number {
  return h.acpOps().filter((op) => op['op'] === 'close' && op['sessionId'] === sessionId).length;
}

/** 派活把这条会话判成没起来的次数（mark-failed-start）。 */
function failedStartCountOf(h: Harness, sessionId: string): number {
  return h
    .acpOps()
    .filter((op) => op['op'] === 'mark-failed-start' && op['sessionId'] === sessionId).length;
}

describe('任务中心暂时查不到这件：没挂进去的会话不算离手', () => {
  it('中心读档失败、视图是空的：在跑的直派会话不关、名额不放', async () => {
    const h = await makeHarness({ centerUnavailable: () => true });
    await limitOne(h);
    // 派活那一刻中心暂不可用：这件没挂进去，会话照起。
    await dispatchOne(h, 't2201');
    expect(h.starts()).toContain('m9-t2201');
    await h.emit(ACP_STATE_EVENT, {
      sessionId: 'm9-t2201',
      memberId: 'antigravity',
      status: 'running',
    });
    // 中心刚起来读档失败：lightView() 回 []，这件本来就不在里面。
    expect(h.center.lightView()).toEqual([]);

    await h.emit(BOARD_STATE_EVENT, boardFrame([]));

    // 查不到不等于离手：会话照跑，不关、不报没起来。
    expect(runningStatusOf(h, 'm9-t2201')).not.toBe('closed');
    expect(closeCountOf(h, 'm9-t2201')).toBe(0);
    expect(failedStartCountOf(h, 'm9-t2201')).toBe(0);
    h.close();
  });

  it('中心里有别的件、就是查不到这件：没挂进去的会话照样不关', async () => {
    let centerDown = true;
    const h = await makeHarness({ centerUnavailable: () => centerDown });
    await limitOne(h);
    await dispatchOne(h, 't2202');
    await h.emit(ACP_STATE_EVENT, {
      sessionId: 'm9-t2202',
      memberId: 'antigravity',
      status: 'running',
    });
    centerDown = false;
    // 中心里另有一件（用户自己建的），视图非空，但就是没有 t2202。
    const published = h.center.publish(
      { role: 'scheduler' },
      {
        id: 't2299',
        title: '用户自己建的一件',
        goal: '把文档改清楚',
        readOnly: true,
        steps: ['读一遍'],
        verify: '看文档',
      },
    );
    expect(published.ok).toBe(true);
    expect(h.center.lightView().map((row) => row.id)).toEqual(['t2299']);

    await h.emit(BOARD_STATE_EVENT, boardFrame([]));

    expect(runningStatusOf(h, 'm9-t2202')).not.toBe('closed');
    expect(closeCountOf(h, 'm9-t2202')).toBe(0);
    expect(failedStartCountOf(h, 'm9-t2202')).toBe(0);
    // 中心那件也没被退回队里：还是用户自己建的那一件在排队，没多出被退回的件。
    expect(h.center.lightView().map((row) => [row.id, row.status])).toEqual([['t2299', 'open']]);
    h.close();
  });
});

describe('中心把这件放回队里：旧会话让出名额，排着的下一件马上起会话', () => {
  it('状态回到排队中、领取记录清空，名额当场让出', async () => {
    const h = await makeHarness();
    await limitOne(h);
    await dispatchOne(h, 't2203');
    await h.emit(ACP_STATE_EVENT, {
      sessionId: 'm9-t2203',
      memberId: 'antigravity',
      status: 'running',
    });
    await dispatchOne(h, 't2204');
    expect(h.deferredIds()).toContain('t2204');

    // 主会话把这件放回队里：状态回排队中、领取记录清空。
    expect(h.center.reassign({ role: 'scheduler' }, { taskId: 't2203' }).ok).toBe(true);
    const row = h.center.lightView().find((item) => item.id === 't2203');
    expect(row?.status).toBe('open');
    expect(row?.claim ?? null).toBeNull();

    // 旧任务队列还写着 queued 的那一帧：名额照让，排着的 t2204 这一拍就起会话。
    await h.emit(
      BOARD_STATE_EVENT,
      boardFrame([{ id: 't2203', title: '任务 t2203', status: 'queued' }]),
    );

    expect(runningStatusOf(h, 'm9-t2203')).toBe('closed');
    expect(h.starts()).toContain('m9-t2204');
    expect(h.deferredIds()).not.toContain('t2204');
    h.close();
  });
});

describe('第二段等待里同一会话重派：旧的那一拍不误杀新会话', () => {
  it('旧轮询到期不关新会话、不把件退回队里，最新一拍照常判', async () => {
    vi.useFakeTimers();
    fakeClock = true;
    try {
      // 第一段 20 毫秒就到点，第二段照规格再等满 120 秒。
      const h = await makeHarness({ startConfirmMs: 20 });
      await limitOne(h);
      await dispatchOne(h, 't2205');
      expect(h.starts()).toContain('m9-t2205');
      // 第一段到点：这一拍进第二段轮询（会话一直没报到在跑）。
      await vi.advanceTimersByTimeAsync(25);
      // 半路把件放回队里（会话让出名额），同一会话号再派一次：旧的那一拍还在等。
      await vi.advanceTimersByTimeAsync(60_000);
      expect(h.center.reassign({ role: 'scheduler' }, { taskId: 't2205' }).ok).toBe(true);
      await h.emit(BOARD_STATE_EVENT, boardFrame([]));
      expect(closeCountOf(h, 'm9-t2205')).toBe(1);
      await dispatchOne(h, 't2205');
      expect(h.starts().filter((id) => id === 'm9-t2205').length).toBe(2);

      // 旧那拍到点（派出后 120 秒）：不许关新会话、不许把件退回队里。
      await vi.advanceTimersByTimeAsync(65_000);
      expect(closeCountOf(h, 'm9-t2205')).toBe(1);
      expect(failedStartCountOf(h, 'm9-t2205')).toBe(0);
      expect(h.center.lightView().find((item) => item.id === 't2205')?.status).toBe('claimed');

      // 新那一拍自己到点还是照常判：会话确实没起来，关掉、放回队里。
      await vi.advanceTimersByTimeAsync(80_000);
      expect(closeCountOf(h, 'm9-t2205')).toBe(2);
      expect(failedStartCountOf(h, 'm9-t2205')).toBe(1);
      expect(h.center.lightView().find((item) => item.id === 't2205')?.status).toBe('open');
      h.close();
    } finally {
      vi.useRealTimers();
      fakeClock = false;
    }
  });
});
