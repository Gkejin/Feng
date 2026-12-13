/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-call */
// 覆盖：plugins/dispatch/server/run-commands.mjs、plugins/dispatch/server/index.mjs、plugins/member-marvis/index.mjs
import { describe, expect, it, vi } from 'vitest';
import { createCenterService } from '../../plugins/task-board/center-service.mjs';

const { default: applyDispatch } = await import('../../plugins/dispatch/server/index.mjs');

const DISPATCH_COMMAND = 'dispatch/command';
const DISPATCH_STATE = 'dispatch/state';
const TASK_BOARD_STATE = 'task-board/state';
const ACP_COMMAND = 'acp/command';
const ACP_STATE = 'acp/state';

type AnyRecord = Record<string, any>;

interface Harness {
  ctx: any;
  events: { event: string; payload: AnyRecord }[];
  fire(event: string, payload: any): Promise<void>;
  command(event: string, payload: any): Promise<void>;
  state(): AnyRecord | null;
  acpOps(): AnyRecord[];
}

async function makeHarness(dataDir: string): Promise<Harness> {
  const events: { event: string; payload: AnyRecord }[] = [];
  const listeners = new Map<string, ((payload: any) => any)[]>();
  const center = createCenterService({ now: () => Date.now(), backgroundTasks: false });
  const ctx: Record<string, unknown> = {
    emit(event: string, payload: any) {
      events.push({ event, payload });
      for (const handler of [...(listeners.get(event) ?? [])]) void handler(payload);
    },
    on(event: string, handler: (payload: any) => any) {
      const current = listeners.get(event) ?? [];
      const stop = () =>
        listeners.set(
          event,
          (listeners.get(event) ?? []).filter((item) => item !== handler),
        );
      listeners.set(event, [...current, handler]);
      return stop;
    },
    effect(run: () => any) {
      run();
    },
    'settings:service': { all: () => ({ values: {} }) },
    get 'task-board:center'() {
      return center;
    },
    'member-registry:registry': { get: () => undefined, list: () => [], register: () => undefined },
  };
  const resources = {
    pluginDir: '/plugins/dispatch',
    dataDir,
    timer: {
      setInterval: () => ({ dispose: () => undefined }),
      setTimeout: (run: () => void, ms: number) => {
        const handle = globalThis.setTimeout(run, Math.min(ms, 60_000));
        handle.unref?.();
        return { dispose: () => globalThis.clearTimeout(handle) };
      },
    },
    pidIsAlive: () => true,
    dispatchStartConfirmMs: 60_000,
  };
  await applyDispatch(ctx, resources);
  const settle = () => new Promise<void>((resolve) => setImmediate(resolve));
  return {
    ctx,
    events,
    async fire(event, payload) {
      for (const handler of [...(listeners.get(event) ?? [])]) await handler(payload);
      await settle();
    },
    async command(event, payload) {
      for (const handler of [...(listeners.get(event) ?? [])]) await handler(payload);
      await settle();
    },
    state: (): AnyRecord | null => {
      const last = events.filter((item) => item.event === DISPATCH_STATE).at(-1);
      return (last?.payload['state'] as AnyRecord | undefined) ?? null;
    },
    acpOps: (): AnyRecord[] =>
      events
        .filter((item) => item.event === ACP_COMMAND && item.payload?.['op'] !== undefined)
        .map((item: { payload: AnyRecord }) => item.payload),
  };
}

/** 和端到端一样：调用方点名的会话号默认就是任务号本身，不带 m9- 前缀。 */
async function dispatchOne(
  h: Harness,
  taskId: string,
  memberId: string,
  text = '',
  sessionId = taskId,
): Promise<void> {
  await h.command(DISPATCH_COMMAND, {
    op: 'dispatch',
    taskId,
    sessionId,
    memberId,
    title: '任务 ' + taskId,
    text: text === '' ? '把 ' + taskId + ' 改好' : text,
    readOnly: true,
  });
}

describe('M12 调用方点名会话不被离手回收', () => {
  it('中心把点名会话那件放回队里后不关会话，第三件仍留在 deferredTaskIds', async () => {
    const h = await makeHarness('/data/m12-regression-limit');
    await h.command(DISPATCH_COMMAND, {
      op: 'memberQuota',
      quota: { members: { claude: { limit: 2, rest: null } }, duty: {} },
    });
    for (const taskId of ['m12-limit-1', 'm12-limit-2']) {
      await dispatchOne(h, taskId, 'claude');
      expect(h.acpOps().some((op) => op['op'] === 'prompt' && op['sessionId'] === taskId)).toBe(
        true,
      );
      // 和真成员一样回一帧在跑：派活照它在跑表数名额，没这一帧两件就都不算占着位置。
      await h.fire(ACP_STATE, {
        type: ACP_STATE,
        memberId: 'claude',
        sessionId: taskId,
        status: 'running',
      });
      expect(
        (h.state()?.['runningSessions'] ?? []).some(
          (row: any) => row.sessionId === taskId && row.status !== 'closed',
        ),
      ).toBe(true);
    }
    // 中心把派出的两件放回队里（状态 open、领取记录清空）：离手循环若把点名会话当派活自起的会话，
    // 就会关掉它们让出名额，第三件被派走而不是排队（t2154）。
    for (const taskId of ['m12-limit-1', 'm12-limit-2']) {
      const requeued = h.ctx['task-board:center'].requeue(
        { role: 'dispatcher' },
        { taskId, reason: '放回' },
      );
      expect(requeued.ok).toBe(true);
    }
    await h.fire(TASK_BOARD_STATE, {
      pluginId: 'task-board',
      state: { center: { tasks: [], events: [] }, tasks: [] },
    });
    expect(h.acpOps().filter((op) => op['op'] === 'close')).toHaveLength(0);
    for (const taskId of ['m12-limit-1', 'm12-limit-2']) {
      expect(
        (h.state()?.['runningSessions'] ?? []).some(
          (row: any) => row.sessionId === taskId && row.status !== 'closed',
        ),
      ).toBe(true);
    }
    await dispatchOne(h, 'm12-limit-3', 'claude');
    await vi.waitFor(() => expect(h.state()?.['deferredTaskIds']).toContain('m12-limit-3'));
    expect(
      h.acpOps().some((op) => op['op'] === 'prompt' && op['sessionId'] === 'm12-limit-3'),
    ).toBe(false);
  });
});

describe('M12 会话归属按调用方有没有点名会话号认', () => {
  it('调用方点名的 m9- 会话不登记：中心放回后不关它，名额照旧占着', async () => {
    const h = await makeHarness('/data/m12-regression-owned-session');
    await h.command(DISPATCH_COMMAND, {
      op: 'memberQuota',
      quota: { members: { claude: { limit: 1, rest: null } }, duty: {} },
    });
    // 会话号写成 m9- 开头也是调用方点名的：登记了就会在中心放回后被当直派会话关掉（t2183）。
    await dispatchOne(h, 'm12-named-1', 'claude', '把 m12-named-1 改好', 'm9-named-1');
    expect(h.acpOps().some((op) => op['op'] === 'prompt' && op['sessionId'] === 'm9-named-1')).toBe(
      true,
    );
    await h.fire(ACP_STATE, {
      type: ACP_STATE,
      memberId: 'claude',
      sessionId: 'm9-named-1',
      status: 'running',
    });
    const requeued = h.ctx['task-board:center'].requeue(
      { role: 'dispatcher' },
      { taskId: 'm12-named-1', reason: '放回' },
    );
    expect(requeued.ok).toBe(true);
    await h.fire(TASK_BOARD_STATE, {
      pluginId: 'task-board',
      state: { center: { tasks: [], events: [] }, tasks: [] },
    });
    // 关会话这一步是变异点：按前缀认归属时这里会发 close、把调用方管的会话关掉。
    expect(h.acpOps().filter((op) => op['op'] === 'close')).toHaveLength(0);
    expect(
      (h.state()?.['runningSessions'] ?? []).some(
        (row: any) => row.sessionId === 'm9-named-1' && row.status !== 'closed',
      ),
    ).toBe(true);
    // 名额照旧被这条会话占着：同成员下一件排队，不被误派出去。
    await dispatchOne(h, 'm12-named-2', 'claude');
    await vi.waitFor(() => expect(h.state()?.['deferredTaskIds']).toContain('m12-named-2'));
    expect(
      h.acpOps().some((op) => op['op'] === 'prompt' && op['sessionId'] === 'm12-named-2'),
    ).toBe(false);
  });

  it('派活自己起的会话照登记：中心放回后关掉它，名额让给下一件', async () => {
    const h = await makeHarness('/data/m12-regression-self-started');
    await h.command(DISPATCH_COMMAND, {
      op: 'memberQuota',
      quota: { members: { claude: { limit: 1, rest: null } }, duty: {} },
    });
    // 调用方不给会话号：派活自己起 m9-<任务号>，这条归派活管，中心放回后要让出名额。
    await h.command(DISPATCH_COMMAND, {
      op: 'dispatch',
      taskId: 'm12-self-1',
      memberId: 'claude',
      title: '任务 m12-self-1',
      text: '把 m12-self-1 改好',
      readOnly: true,
    });
    expect(
      h.acpOps().some((op) => op['op'] === 'prompt' && op['sessionId'] === 'm9-m12-self-1'),
    ).toBe(true);
    await h.fire(ACP_STATE, {
      type: ACP_STATE,
      memberId: 'claude',
      sessionId: 'm9-m12-self-1',
      status: 'running',
    });
    const requeued = h.ctx['task-board:center'].requeue(
      { role: 'dispatcher' },
      { taskId: 'm12-self-1', reason: '放回' },
    );
    expect(requeued.ok).toBe(true);
    await h.fire(TASK_BOARD_STATE, {
      pluginId: 'task-board',
      state: { center: { tasks: [], events: [] }, tasks: [] },
    });
    await vi.waitFor(() =>
      expect(
        h.acpOps().some((op) => op['op'] === 'close' && op['sessionId'] === 'm9-m12-self-1'),
      ).toBe(true),
    );
    expect(
      (h.state()?.['runningSessions'] ?? []).some(
        (row: any) => row.sessionId === 'm9-m12-self-1' && row.status !== 'closed',
      ),
    ).toBe(false);
    // 名额让出来了：同成员下一件直接派出去。
    await dispatchOne(h, 'm12-self-2', 'claude');
    await vi.waitFor(() =>
      expect(
        h.acpOps().some((op) => op['op'] === 'prompt' && op['sessionId'] === 'm12-self-2'),
      ).toBe(true),
    );
  });
});
