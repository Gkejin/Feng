// 覆盖：dispatch
import { describe, expect, it } from 'vitest';
import { createCenterService } from '../../plugins/task-board/center-service.mjs';

const dispatchUrl = new URL('../../plugins/dispatch/server/index.mjs', import.meta.url).href;
const { default: applyDispatch } = (await import(dispatchUrl)) as {
  default: (ctx: unknown, resources: unknown) => Promise<unknown>;
};

const COMMAND_EVENT = 'dispatch/command';
const HEALTH_REPORT_EVENT = 'health/report';
const NOTICE_EVENT = 'dispatch/notice';
const STATE_EVENT = 'dispatch/state';
const ACP_STATE_EVENT = 'acp/state';

type Listener = (payload: Record<string, unknown>) => void | Promise<void>;

interface DispatchRecord {
  readonly taskId: string;
  readonly memberId: string;
  readonly reason: string;
  readonly queued: boolean;
}

interface DispatchState {
  readonly runningSessions: { readonly sessionId: string; readonly memberId: string }[];
  readonly dispatchRecords: DispatchRecord[];
  readonly dispatchFailures: { readonly taskId: string }[];
  readonly deferredTaskIds: string[];
}

interface Notice {
  readonly kind: string;
  readonly message: string;
  readonly taskId?: string;
}

interface CenterTask {
  readonly id: string;
  readonly status: string;
}

interface Harness {
  readonly center: ReturnType<typeof createCenterService>;
  dispatch(payload: Record<string, unknown>): Promise<void>;
  emit(event: string, payload: Record<string, unknown>): Promise<void>;
  state(): DispatchState;
  notices(): Notice[];
  task(id: string): CenterTask | undefined;
}

async function makeHarness(): Promise<Harness> {
  const listeners = new Map<string, Listener[]>();
  const states: DispatchState[] = [];
  const notices: Notice[] = [];
  const center = createCenterService({ now: () => 1_000 });
  const latest = (): DispatchState =>
    states[states.length - 1] ?? {
      runningSessions: [],
      dispatchRecords: [],
      dispatchFailures: [],
      deferredTaskIds: [],
    };
  const ctx: Record<string, unknown> = {
    emit(event: string, payload: Record<string, unknown>): void {
      if (
        event === STATE_EVENT &&
        typeof payload['state'] === 'object' &&
        payload['state'] !== null
      ) {
        states.push(payload['state'] as DispatchState);
      }
      if (event === NOTICE_EVENT) notices.push(payload as unknown as Notice);
      for (const handler of [...(listeners.get(event) ?? [])]) void handler(payload);
    },
    on(event: string, handler: Listener) {
      listeners.set(event, [...(listeners.get(event) ?? []), handler]);
      return () => {
        listeners.set(
          event,
          (listeners.get(event) ?? []).filter((item) => item !== handler),
        );
      };
    },
    effect(run: () => (() => void) | void) {
      run();
      return () => undefined;
    },
    'settings:service': { all: () => ({ values: {} as Record<string, unknown> }) },
    'task-board:center': center,
  };
  const resources = {
    // 临时数据目录：额度窗口不落盘，本用例只走体检报的额度。
    dataDir: '/data/dispatch-antigravity-queued',
    pluginDir: '/plugins/dispatch',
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
    async dispatch(payload) {
      for (const handler of [...(listeners.get(COMMAND_EVENT) ?? [])]) {
        await handler({ op: 'dispatch', ...payload });
      }
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
    },
    async emit(event, payload) {
      for (const handler of [...(listeners.get(event) ?? [])]) await handler(payload);
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
    },
    state: latest,
    notices: () => notices,
    task(id) {
      return (center.view().tasks as unknown as CenterTask[]).find((item) => item.id === id);
    },
  };
}

/** 体检报 Antigravity 额度用完，重置时刻还没到：和资源总览里「第三方额度用完」同一条路。 */
function reportAntigravityQuota(harness: Harness, resetAt: number): Promise<void> {
  return harness.emit(HEALTH_REPORT_EVENT, {
    report: {
      rows: [
        { id: 'antigravity', checks: [{ name: 'quota', status: '有问题', resetAt }] },
        { id: 'marvis', checks: [{ name: 'cli', status: '正常' }] },
      ],
    },
  });
}

describe('派活给额度用完的 Antigravity：不一声不响停在排队', () => {
  it('没起会话，但派活回执、任务中心和通知都写清额度用完和怎么办', async () => {
    const harness = await makeHarness();
    // 闸门拿真时钟比：重置时刻按现在往后推，写死某个钟点过了点就放行，用例会一直挂。
    const resetAt = Date.now() + 2 * 60 * 60_000;
    await reportAntigravityQuota(harness, resetAt);
    const taskId = 'mcp-26548-1796862272843';

    await harness.dispatch({
      taskId,
      sessionId: `m9-${taskId}`,
      memberId: 'antigravity',
      title: '改这张卡',
      text: '把这张卡改好',
      readOnly: true,
      verify: '看一眼结果',
    });

    // 额度闸门照旧挡着：本机没起 Antigravity 会话。
    expect(harness.state().runningSessions).toEqual([]);
    // 这件还在待派里（旧队列照旧排队），但没有被记成失败。
    expect(harness.state().deferredTaskIds).toContain(taskId);
    expect(harness.state().dispatchFailures).toEqual([]);

    // 派活回执里带得上原因：dispatch_task 的 record.reason 就取自这条记录。
    const record = harness.state().dispatchRecords.find((item) => item.taskId === taskId);
    expect(record?.queued).toBe(true);
    expect(String(record?.reason)).toContain('额度');
    expect(String(record?.reason)).toContain('换人派');
    expect(String(record?.reason)).toContain(String(new Date(resetAt).getFullYear()));

    // 任务中心那件点开就看得到为什么还没起。
    expect(harness.task(taskId)).toBeDefined();
    const events = harness.center.view().events as unknown as {
      taskId: string;
      text: string;
    }[];
    const note = events
      .filter((item) => item.taskId === taskId)
      .map((item) => item.text)
      .join('\n');
    expect(note).toContain('额度');

    // 通知带任务编号：只等这件的 task_wait 当场醒得来，理由原文一并送到。
    const notice = harness.notices().find((item) => item.taskId === taskId);
    expect(notice?.kind).toBe('quota_blocked');
    expect(String(notice?.message)).toContain('额度');
    expect(String(notice?.message)).toContain('换人派');
  });

  it('同一时刻派给额度正常的 Marvis：照常起会话，不被额度那道闸门挡', async () => {
    const harness = await makeHarness();
    const resetAt = Date.now() + 2 * 60 * 60_000;
    await reportAntigravityQuota(harness, resetAt);
    const taskId = 'mcp-26548-1796862277793';

    await harness.dispatch({
      taskId,
      sessionId: `m9-${taskId}`,
      memberId: 'marvis',
      title: '查这张卡',
      text: '把这张卡查清楚',
      readOnly: true,
      verify: '看一眼结果',
    });
    await harness.emit(ACP_STATE_EVENT, {
      sessionId: `m9-${taskId}`,
      memberId: 'marvis',
      status: 'running',
    });

    expect(harness.state().runningSessions.map((item) => item.memberId)).toContain('marvis');
    expect(harness.state().deferredTaskIds).not.toContain(taskId);
  });
});
