import { describe, expect, it } from 'vitest';
import { createCenterService } from '../../plugins/task-board/center-service.mjs';

const dispatchUrl = new URL('../../plugins/dispatch/server/index.mjs', import.meta.url).href;
const { default: applyDispatch } = (await import(dispatchUrl)) as {
  default: (ctx: unknown, resources: unknown) => Promise<unknown>;
};

const COMMAND_EVENT = 'dispatch/command';
const ATTENTION_EVENT = 'member/attention';
const SCHEDULER = { role: 'scheduler' };

type Listener = (payload: Record<string, unknown>) => void | Promise<void>;

interface CenterTask {
  readonly id: string;
  readonly status: string;
  readonly claim: { readonly memberId: string; readonly sessionId: string } | null;
  readonly submission: { readonly summary: string } | null;
  readonly review: { readonly note: string } | null;
}

async function makeHarness() {
  const listeners = new Map<string, Listener[]>();
  const center = createCenterService({ now: () => 1_000 });
  const ctx: Record<string, unknown> = {
    emit(event: string, payload: Record<string, unknown>): void {
      for (const handler of [...(listeners.get(event) ?? [])]) void handler(payload);
    },
    on(event: string, handler: Listener) {
      const current = [...(listeners.get(event) ?? []), handler];
      listeners.set(event, current);
      return () =>
        listeners.set(
          event,
          current.filter((item) => item !== handler),
        );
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
    center,
    /** 用户先在任务中心建好这件，还没人领。 */
    prepublish(taskId: string, title: string) {
      const result = center.act(
        'publish',
        SCHEDULER,
        {
          id: taskId,
          title,
          goal: title,
          steps: [`改 ${taskId}`],
          verify: '跑相关单测',
          writeScope: ['*'],
          taskType: '功能',
        },
        undefined,
      );
      expect(result.ok).toBe(true);
      expect(result.task?.status).toBe('open');
    },
    async dispatch(payload: Record<string, unknown>) {
      for (const handler of [...(listeners.get(COMMAND_EVENT) ?? [])])
        await handler({ op: 'dispatch', ...payload });
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
    },
    async emit(event: string, payload: Record<string, unknown>) {
      for (const handler of [...(listeners.get(event) ?? [])]) await handler(payload);
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
    },
    task(taskId: string): CenterTask {
      return center.view().tasks.find((item) => item.id === taskId) as CenterTask;
    },
    kinds(taskId: string): string[] {
      return center
        .view()
        .events.filter((item) => item.taskId === taskId)
        .map((item) => String(item.kind));
    },
  };
}

function dispatchPayload(
  taskId: string,
  extra: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    taskId,
    sessionId: `m9-${taskId}`,
    memberId: 'marvis',
    title: `任务 ${taskId}`,
    text: `把 ${taskId} 改好`,
    ...extra,
  };
}

function completed(taskId: string): Record<string, unknown> {
  return {
    type: ATTENTION_EVENT,
    pluginId: 'member-marvis',
    memberId: 'marvis',
    sessionId: `m9-${taskId}`,
    round: 1,
    reason: 'completed',
    title: 'Marvis 已完成',
    body: '改好了，跑过单测',
    taskComplete: true,
  };
}

describe('派活按任务中心里已有的编号派', () => {
  it('已有编号：领下来标成在做，交回后变待验收，不再重复发布', async () => {
    const h = await makeHarness();
    h.prepublish('ex-1', '用户先建好的这件');

    await h.dispatch(dispatchPayload('ex-1'));

    const claimed = h.task('ex-1');
    expect(claimed.status).toBe('claimed');
    expect(claimed.claim).toMatchObject({ memberId: 'marvis', sessionId: 'm9-ex-1' });
    // 只领、不再发布：发布会被「编号已经有了」挡下，中心那件就永远停在待领。
    expect(h.kinds('ex-1')).toEqual(['published', 'claimed']);

    await h.emit(ATTENTION_EVENT, completed('ex-1'));

    const submitted = h.task('ex-1');
    expect(submitted.status).toBe('submitted');
    expect(submitted.submission?.summary).toContain('改好了，跑过单测');
    expect(h.kinds('ex-1')).toEqual(['published', 'claimed', 'submitted']);
  });

  it('已有编号却领不下来：落一条事件进事件表，不静默', async () => {
    const h = await makeHarness();
    h.prepublish('ex-2', '用户先建好的这件');
    // 同一个会话手上已经有这件：claim 会被挡下，退回 startBySelf 也接不了。
    h.center.act(
      'claim',
      { role: 'dispatcher' },
      { taskId: 'ex-2', memberId: 'marvis', sessionId: 'm9-ex-2' },
      undefined,
    );
    expect(h.task('ex-2').status).toBe('claimed');

    await h.dispatch(dispatchPayload('ex-2'));

    expect(h.kinds('ex-2')).toContain('dispatch_attach_failed');
    // 中心那件不被改成别的状态。
    expect(h.task('ex-2').status).toBe('claimed');
  });

  it('新编号：照旧发布并标成在做，交回后直接验收', async () => {
    const h = await makeHarness();

    await h.dispatch(dispatchPayload('new-1'));

    expect(h.task('new-1').status).toBe('claimed');
    expect(h.kinds('new-1')).toEqual(['published', 'claimed']);

    await h.emit(ATTENTION_EVENT, completed('new-1'));

    expect(h.task('new-1').status).toBe('accepted');
    expect(h.task('new-1').review?.note).toContain('dispatch_task');
  });
});
