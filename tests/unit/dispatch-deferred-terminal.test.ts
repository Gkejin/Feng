import { describe, expect, it } from 'vitest';

const dispatchUrl = new URL('../../plugins/dispatch/server/index.mjs', import.meta.url).href;
const { default: applyDispatch } = (await import(dispatchUrl)) as {
  default: (ctx: unknown, resources: unknown) => Promise<unknown>;
};

type Rpc = Record<string, unknown>;
type Listener = (payload: Rpc) => void | Promise<void>;

function isRecord(value: unknown): value is Rpc {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** 建一份最小派活外壳：规则服务把三件活都判成排队，再自己推任务中心状态。 */
async function makeHarness() {
  const listeners = new Map<string, Listener[]>();
  const events: { event: string; payload: Rpc }[] = [];
  const ctx: Rpc = {
    emit(event: string, payload: Rpc): void {
      events.push({ event, payload });
      for (const handler of [...(listeners.get(event) ?? [])]) void handler(payload);
    },
    on(event: string, handler: Listener): () => void {
      const current = [...(listeners.get(event) ?? []), handler];
      listeners.set(event, current);
      return () => {
        listeners.set(
          event,
          current.filter((item) => item !== handler),
        );
      };
    },
    effect(run: () => (() => void) | void): () => void {
      run();
      return () => undefined;
    },
    'settings:service': { all: () => ({ values: {} }) },
    'dispatch-rules:service': {
      plan: () => ({
        memberId: 'feng',
        model: '',
        effort: '',
        allowSameVendorSubSessions: false,
        queued: true,
        ruleId: 'queued-rule',
        reasons: [],
      }),
    },
  };
  const resources = {
    dataDir: '/data/dispatch',
    pluginDir: '/plugins/dispatch',
    timer: { setInterval: () => ({ dispose: () => undefined }) },
  };
  await applyDispatch(ctx, resources);
  const fire = async (event: string, payload: Rpc) => {
    for (const handler of [...(listeners.get(event) ?? [])]) await handler(payload);
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
  };
  const latestState = (): Rpc => {
    const last = events.filter((item) => item.event === 'dispatch/state').at(-1);
    return isRecord(last?.payload['state']) ? last!.payload['state'] as Rpc : {};
  };
  return { events, fire, latestState };
}

function deferredIds(state: Rpc): string[] {
  const ids = state['deferredTaskIds'];
  return Array.isArray(ids) ? ids.filter((id): id is string => typeof id === 'string') : [];
}

function dispatchRecord(state: Rpc, taskId: string): Rpc | undefined {
  const records = state['dispatchRecords'];
  return Array.isArray(records)
    ? (records as Rpc[]).find((item) => item['taskId'] === taskId)
    : undefined;
}

describe('派活待派队列遇任务中心终态', () => {
  it('已作废的活清出待派队列且排队记录撤销，被挡的一件不堵住后到的新活', async () => {
    const h = await makeHarness();
    // 顺序：作废、被挡、新活。被挡的一件 duty 为 false，重排时会被挡下。
    await h.fire('dispatch/command', {
      op: 'dispatch',
      taskId: 'cancelled',
      sessionId: 'cancelled-session',
      memberId: 'feng',
      title: '已作废',
      text: '这件已作废',
      duty: { feng: false },
    });
    await h.fire('dispatch/command', {
      op: 'dispatch',
      taskId: 'blocked',
      sessionId: 'blocked-session',
      memberId: 'feng',
      title: '被挡的活',
      text: '这件还在队里',
      duty: { feng: false },
    });
    await h.fire('dispatch/command', {
      op: 'dispatch',
      taskId: 'fresh',
      sessionId: 'fresh-session',
      memberId: 'feng',
      title: '新活',
      text: '这件该派出去',
      duty: { feng: true },
    });
    expect(deferredIds(h.latestState())).toEqual(['cancelled', 'blocked', 'fresh']);
    expect(dispatchRecord(h.latestState(), 'cancelled')?.['queued']).toBe(true);

    // 推一次任务中心状态：作废的已经是终态，另外两件还在队里。
    await h.fire('task-board/state', {
      pluginId: 'task-board',
      state: {
        tasks: [
          { id: 'cancelled', title: '已作废', status: 'cancelled' },
          { id: 'blocked', title: '被挡的活', status: 'queued' },
          { id: 'fresh', title: '新活', status: 'queued' },
        ],
      },
    });
    const afterBoard = h.latestState();
    expect(deferredIds(afterBoard)).toEqual(['blocked', 'fresh']);
    expect(dispatchRecord(afterBoard, 'cancelled')?.['queued']).toBe(false);
    expect(dispatchRecord(afterBoard, 'fresh')?.['queued']).toBe(true);

    // 外壳更新名额触发重排：blocked 被挡下，fresh 照样能出队。
    await h.fire('dispatch/command', { op: 'memberQuota', quota: {} });
    expect(deferredIds(h.latestState())).toEqual([]);
    expect(
      h.events.some(
        (item) =>
          item.event === 'acp/command' &&
          item.payload['op'] === 'start' &&
          item.payload['sessionId'] === 'fresh-session',
      ),
    ).toBe(true);
  });

  it('排队里还是 open 的活推任务中心状态后仍留在待派队列，排队记录不变', async () => {
    const h = await makeHarness();
    await h.fire('dispatch/command', {
      op: 'dispatch',
      taskId: 'still-open',
      sessionId: 'still-open-session',
      memberId: 'feng',
      title: '还开着的活',
      text: '这件在任务中心还是 open',
      duty: { feng: false },
    });
    expect(deferredIds(h.latestState())).toEqual(['still-open']);
    expect(dispatchRecord(h.latestState(), 'still-open')?.['queued']).toBe(true);

    // 推一次任务中心状态：状态是 open，不是终态，不该清出待派队列。
    await h.fire('task-board/state', {
      pluginId: 'task-board',
      state: {
        tasks: [{ id: 'still-open', title: '还开着的活', status: 'open' }],
      },
    });
    const afterBoard = h.latestState();
    expect(deferredIds(afterBoard)).toEqual(['still-open']);
    expect(dispatchRecord(afterBoard, 'still-open')?.['queued']).toBe(true);
  });
});
