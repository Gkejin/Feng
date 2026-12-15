import { describe, expect, it } from 'vitest';
import { createCenterService } from '../../plugins/task-board/center-service.mjs';

const dispatchUrl = new URL('../../plugins/dispatch/server/index.mjs', import.meta.url).href;
const { default: applyDispatch } = (await import(dispatchUrl)) as {
  default: (ctx: unknown, resources: unknown) => Promise<unknown>;
};

const COMMAND_EVENT = 'dispatch/command';
const ATTENTION_EVENT = 'member/attention';
const ACP_EVENT = 'acp/command';
const SCHEDULER = { role: 'scheduler' } as const;

type Listener = (payload: Record<string, unknown>) => unknown;

interface DispatchResult {
  readonly ok?: boolean;
  readonly error?: string;
}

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
  // 起成员会话走 acp/command 的 start：记下会话号，用来断言「没起会话」。
  const starts: string[] = [];
  listeners.set(ACP_EVENT, [
    (payload) => {
      if (payload['op'] === 'start') starts.push(String(payload['sessionId']));
    },
  ]);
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
    /** 起过成员会话的会话号，按顺序。 */
    starts,
    /** 用户先在任务中心建好这件，还没人领。 */
    prepublish(taskId: string, title: string, extra: Record<string, unknown> = {}) {
      const result = center.act('publish', SCHEDULER, {
        id: taskId,
        title,
        goal: title,
        steps: [`改 ${taskId}`],
        verify: '跑相关单测',
        writeScope: ['*'],
        taskType: '功能',
        ...extra,
      });
      expect(result.ok).toBe(true);
      expect(result.task?.status).toBe('open');
    },
    /** 用户先建的粗件：界面发来的缺字段件照常待领，等主助手补全。 */
    prepublishRough(taskId: string, extra: Record<string, unknown> = {}) {
      const result = center.act(
        'publish',
        { role: 'user' },
        {
          id: taskId,
          title: `没写完的 ${taskId}`,
          goal: `做 ${taskId}`,
          steps: [`改 ${taskId}`],
          verify: '',
          writeScope: ['plugins/dispatch'],
          ...extra,
        },
      );
      expect(result.ok).toBe(true);
      expect(result.task?.status).toBe('open');
    },
    async dispatch(payload: Record<string, unknown>) {
      let result: DispatchResult | undefined;
      for (const handler of [...(listeners.get(COMMAND_EVENT) ?? [])])
        result = (await handler({ op: 'dispatch', ...payload })) as DispatchResult | undefined;
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
      return result;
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
    h.prepublish('ex-1', '事先建好的这件');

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
    h.prepublish('ex-2', '事先建好的这件');
    // 这件已经被另一个会话领下：claim 领不到，退回 startBySelf 也接不了。
    h.center.act(
      'claim',
      { role: 'dispatcher' },
      { taskId: 'ex-2', memberId: 'marvis', sessionId: 'm9-ex-2-other' },
    );
    expect(h.task('ex-2').status).toBe('claimed');

    await h.dispatch(dispatchPayload('ex-2'));

    expect(h.kinds('ex-2')).toContain('dispatch_attach_failed');
    // 中心那件不被改成别的状态。
    expect(h.task('ex-2').status).toBe('claimed');
  });

  it('没派出过的件按编号点名派照领：变成进行中并记下成员会话', async () => {
    const h = await makeHarness();
    h.prepublish('off-1', '事先建好的这件');
    // 任务中心不自动派：事先建好的件没有派出记号，按编号点名派才开工。
    expect(h.center.view().tasks.find((task) => task.id === 'off-1')?.dispatchRequested).toBe(
      false,
    );

    await h.dispatch(dispatchPayload('off-1'));

    // 点名派不用先有派出记号：中心那件领下来、会话记进 claim，交回才写得回中心。
    const claimed = h.task('off-1');
    expect(claimed.status).toBe('claimed');
    expect(claimed.claim).toMatchObject({ memberId: 'marvis', sessionId: 'm9-off-1' });
  });

  it('要改仓库文件的件：交给任务中心先备工作副本，不直接对着主仓库起会话', async () => {
    const h = await makeHarness();
    h.prepublish('repo-1', '改仓库的这件', { repoPath: '/repo', writeScope: ['a.txt'] });

    await h.dispatch({ ...dispatchPayload('repo-1'), sessionId: undefined, memberId: 'feng' });

    expect(h.starts).not.toContain('m9-repo-1');
    expect(h.kinds('repo-1')).toContain('reassigned');
    const task = h.center.view().tasks.find((item) => item.id === 'repo-1');
    expect(task?.dispatchRequested).toBe(true);
    expect(task?.pinnedMember).toBe('feng');
  });

  it('要改仓库文件但依赖没过：照旧当场回失败带依赖编号', async () => {
    const h = await makeHarness();
    h.prepublish('repo-a', '前面那件');
    h.prepublish('repo-b', '后面那件', {
      repoPath: '/repo',
      writeScope: ['a.txt'],
      dependsOn: ['repo-a'],
    });

    const result = await h.dispatch({ ...dispatchPayload('repo-b'), sessionId: undefined });

    expect(result?.ok).toBe(false);
    expect(String(result?.error)).toContain('repo-a');
    expect(h.starts).toEqual([]);
  });

  it('依赖没通过：回失败带依赖编号，不起成员会话', async () => {
    const h = await makeHarness();
    h.prepublish('dep-a', '前面那件');
    h.prepublish('dep-b', '等 dep-a 的这件', { dependsOn: ['dep-a'] });

    const result = await h.dispatch(dispatchPayload('dep-b'));

    expect(result?.ok).toBe(false);
    expect(String(result?.error)).toContain('dep-a');
    // 中心那件没被改状态，也没起成员会话。
    expect(h.task('dep-b').status).toBe('open');
    expect(h.starts).not.toContain('m9-dep-b');
  });

  it('主会话已自己接着的那件再按编号派：补上会话号', async () => {
    const h = await makeHarness();
    h.prepublish('self-1', '主会话自己接的这件');
    const started = h.center.act('startBySelf', SCHEDULER, { taskId: 'self-1', who: 'marvis' });
    expect(started.ok).toBe(true);
    expect(h.task('self-1').claim?.sessionId).toBe('');

    await h.dispatch(dispatchPayload('self-1'));

    expect(h.task('self-1').status).toBe('claimed');
    expect(h.task('self-1').claim?.sessionId).toBe('m9-self-1');
  });

  it('新编号：照旧发布并标成在做，交回后直接验收', async () => {
    const h = await makeHarness();

    await h.dispatch(dispatchPayload('new-1', { writeScope: ['plugins/dispatch'] }));

    expect(h.task('new-1').status).toBe('claimed');
    expect(h.kinds('new-1')).toEqual(['published', 'claimed']);

    await h.emit(ATTENTION_EVENT, completed('new-1'));

    expect(h.task('new-1').status).toBe('accepted');
    expect(h.task('new-1').review?.note).toContain('dispatch_task');
  });

  it('空范围非只读件：拒绝并报缺改哪些文件，不按整仓记', async () => {
    const h = await makeHarness();

    const result = await h.dispatch(dispatchPayload('empty-scope-1', { writeScope: [] }));

    expect(result?.ok).toBe(false);
    expect(String(result?.error)).toContain('缺改哪些文件（只读的活写 readOnly）');
    expect(h.starts).not.toContain('m9-empty-scope-1');
    expect(h.center.view().tasks.some((task) => task.id === 'empty-scope-1')).toBe(false);
  });

  it('只读件：写范围留空照发，不报缺字段', async () => {
    const h = await makeHarness();

    const result = await h.dispatch(dispatchPayload('read-only-1', { readOnly: true }));

    expect(result?.ok).not.toBe(false);
    expect(h.starts).toContain('m9-read-only-1');
    expect(h.task('read-only-1')).toMatchObject({ readOnly: true, writeScope: [] });
  });

  it('已有编号但没写怎么验：发卡前拒绝并报缺怎么验', async () => {
    const h = await makeHarness();
    h.prepublishRough('no-verify-1');

    const result = await h.dispatch(dispatchPayload('no-verify-1'));

    expect(result?.ok).toBe(false);
    expect(String(result?.error)).toContain('缺怎么验');
    expect(h.starts).not.toContain('m9-no-verify-1');
  });
});
