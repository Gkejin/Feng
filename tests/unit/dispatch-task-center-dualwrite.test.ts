import { describe, expect, it } from 'vitest';
import { createCenterService } from '../../plugins/task-board/center-service.mjs';

const dispatchUrl = new URL('../../plugins/dispatch/server/index.mjs', import.meta.url).href;
const { default: applyDispatch } = (await import(dispatchUrl)) as {
  default: (ctx: unknown, resources: unknown) => Promise<unknown>;
};

const COMMAND_EVENT = 'dispatch/command';
const TASK_BOARD_COMMAND_EVENT = 'task-board/command';
const ATTENTION_EVENT = 'member/attention';

type Listener = (payload: Record<string, unknown>) => void | Promise<void>;

interface HarnessEvent {
  readonly event: string;
  readonly payload: Record<string, unknown>;
}

interface CenterTask {
  readonly id: string;
  readonly title: string;
  readonly notes: string;
  readonly status: string;
  readonly pinnedMember: string;
  readonly readOnly: boolean;
  readonly writeScope: string[];
  readonly review: { readonly note: string } | null;
  readonly cancelReason: string;
}

interface Harness {
  readonly events: HarnessEvent[];
  readonly center: ReturnType<typeof createCenterService>;
  dispatch(payload: Record<string, unknown>): Promise<void>;
  emit(event: string, payload: Record<string, unknown>): Promise<void>;
  tasks(): CenterTask[];
}

async function makeHarness(): Promise<Harness> {
  const listeners = new Map<string, Listener[]>();
  const events: HarnessEvent[] = [];
  const center = createCenterService({ now: () => 1_000 });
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
      run();
      return () => undefined;
    },
    'settings:service': { all: () => ({ values: {} as Record<string, unknown> }) },
    'task-board:center': center,
  };
  const resources = {
    dataDir: '/data/dispatch',
    pluginDir: '/plugins/dispatch',
    timer: { setInterval: () => ({ dispose: () => undefined }) },
  };
  await applyDispatch(ctx, resources);
  return {
    events,
    center,
    async dispatch(payload) {
      for (const handler of [...(listeners.get(COMMAND_EVENT) ?? [])]) {
        await handler({ op: 'dispatch', ...payload });
      }
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
    },
    async emit(event, payload) {
      for (const handler of [...(listeners.get(event) ?? [])]) {
        await handler(payload);
      }
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
    },
    tasks() {
      return center.view().tasks;
    },
  };
}

function queueOps(events: HarnessEvent[]): Record<string, unknown>[] {
  return events
    .filter((item) => item.event === TASK_BOARD_COMMAND_EVENT && item.payload['op'] === 'queue')
    .map((item) => item.payload);
}

function payloadOf(taskId: string, extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    taskId,
    sessionId: `m9-${taskId}`,
    memberId: 'feng',
    title: `任务 ${taskId}`,
    text: `把 ${taskId} 改好`,
    ...extra,
  };
}

describe('dispatch_task 同时记进任务中心', () => {
  it('派一件：任务中心多一件，点名、只读还是改文件、经 dispatch_task 派出都对', async () => {
    const harness = await makeHarness();

    await harness.dispatch(payloadOf('dt-1'));

    const tasks = harness.tasks();
    expect(tasks).toHaveLength(1);
    expect(tasks[0]).toMatchObject({
      id: 'dt-1',
      title: '任务 dt-1',
      pinnedMember: 'feng',
      readOnly: false,
      status: 'claimed',
    });
    expect(tasks[0]?.notes).toContain('经 dispatch_task 派出');
    // 没报改哪些文件时按整个仓库记，不当成只读。
    expect(tasks[0]?.writeScope).toEqual(['*']);
    // 旧队列那件照发，双写不动它。
    expect(queueOps(harness.events)).toHaveLength(1);
  });

  it('只读的活、报了的写范围，原样记到任务中心那件上', async () => {
    const harness = await makeHarness();

    await harness.dispatch(payloadOf('dt-2', { readOnly: true }));
    await harness.dispatch(payloadOf('dt-3', { writeScope: ['src'] }));

    const [readOnlyTask, scopeTask] = harness.tasks();
    expect(readOnlyTask).toMatchObject({ id: 'dt-2', readOnly: true, writeScope: [] });
    expect(scopeTask).toMatchObject({ id: 'dt-3', readOnly: false, writeScope: ['src'] });
  });

  it('成员做完：任务中心那件变成通过，验收带一句说明', async () => {
    const harness = await makeHarness();
    await harness.dispatch(payloadOf('dt-4'));

    await harness.emit(ATTENTION_EVENT, {
      sessionId: 'm9-dt-4',
      reason: 'completed',
      title: '做完一轮',
      body: '改好了，跑过单测',
    });

    const task = harness.tasks()[0];
    expect(task?.status).toBe('accepted');
    expect(task?.review?.note).toContain('dispatch_task');
  });

  it('成员交回写着「状态：没做完」：不按做完验收，记成卡住带上那行', async () => {
    // 2026-12-15 mcp-3088-1797328580356：风没有联网工具，交回写「状态：没做完：……」，照样被记成已完成。
    const harness = await makeHarness();
    await harness.dispatch(payloadOf('dt-6'));

    await harness.emit(ATTENTION_EVENT, {
      sessionId: 'm9-dt-6',
      reason: 'completed',
      title: '做完一轮',
      body: '第 1 轮完成。',
      lastReply:
        '说法提醒：这次说得清楚。\n\n状态：没做完：没有联网搜索工具，查不到官方页面\n\n**卡在哪**\n- 要能读网页的工具',
    });

    const task = harness.tasks()[0] as CenterTask & { stuckReason: string };
    expect(task.status).toBe('stuck');
    expect(task.stuckReason).toContain('状态：没做完：没有联网搜索工具');
    expect(task.review).toBeNull();
  });

  it('交回写「状态：做完」、正文里提到别人没做完：照常验收', async () => {
    const harness = await makeHarness();
    await harness.dispatch(payloadOf('dt-7'));

    await harness.emit(ATTENTION_EVENT, {
      sessionId: 'm9-dt-7',
      reason: 'completed',
      title: '做完一轮',
      body: '第 1 轮完成。',
      lastReply: '状态：做完，提交 abc1234\n上一轮的人写过「状态：没做完」，这次补齐了',
    });

    expect(harness.tasks()[0]?.status).toBe('accepted');
  });

  it('成员失败：任务中心那件作废，原因照报上来的写', async () => {
    const harness = await makeHarness();
    await harness.dispatch(payloadOf('dt-5'));

    await harness.emit(ATTENTION_EVENT, {
      sessionId: 'm9-dt-5',
      reason: 'aborted',
      title: '会话出错',
      body: '额度用完了',
    });

    const task = harness.tasks()[0];
    expect(task?.status).toBe('cancelled');
    expect(task?.cancelReason).toContain('额度用完了');
  });

  it('别的会话报结果不动任务中心那件', async () => {
    const harness = await makeHarness();
    await harness.dispatch(payloadOf('dt-6'));

    await harness.emit(ATTENTION_EVENT, {
      sessionId: 'other-session',
      reason: 'completed',
      title: '',
      body: '',
    });

    expect(harness.tasks()[0]?.status).toBe('claimed');
  });
});
