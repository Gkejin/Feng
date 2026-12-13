import { describe, expect, it } from 'vitest';
import { createCenterService } from '../../plugins/task-board/center-service.mjs';

const dispatchUrl = new URL('../../plugins/dispatch/server/index.mjs', import.meta.url).href;
const { default: applyDispatch } = (await import(dispatchUrl)) as {
  default: (ctx: unknown, resources: unknown) => Promise<unknown>;
};

const COMMAND_EVENT = 'dispatch/command';
const ATTENTION_EVENT = 'member/attention';
const ACP_STATE_EVENT = 'acp/state';
type Listener = (payload: Record<string, unknown>) => void | Promise<void>;

async function makeHarness() {
  const listeners = new Map<string, Listener[]>();
  const center = createCenterService({ now: () => 1_000 });
  const ctx: Record<string, unknown> = {
    emit(event: string, payload: Record<string, unknown>): void {
      for (const handler of [...(listeners.get(event) ?? [])]) void handler(payload);
    },
    on(event: string, handler: Listener) {
      const arr = [...(listeners.get(event) ?? []), handler];
      listeners.set(event, arr);
      return () =>
        listeners.set(
          event,
          arr.filter((i) => i !== handler),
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
    async dispatch(payload: Record<string, unknown>) {
      for (const h of [...(listeners.get(COMMAND_EVENT) ?? [])])
        await h({ op: 'dispatch', ...payload });
      await new Promise((r) => setTimeout(r, 0));
    },
    async emit(event: string, payload: Record<string, unknown>) {
      for (const h of [...(listeners.get(event) ?? [])]) await h(payload);
      await new Promise((r) => setTimeout(r, 0));
    },
    tasks() {
      return center.view().tasks;
    },
  };
}

const marvisTask = {
  taskId: 'mcp-marvis-center',
  sessionId: 'm9-mcp-marvis-center',
  memberId: 'marvis',
  title: '把文件导出来',
  text: '把文件都导出来',
};

describe('派给 marvis 的活在任务中心有镜像且跟着会话结果变', () => {
  it('派出后有中心镜像；收到完成事件后那件变 accepted', async () => {
    const h = await makeHarness();
    await h.dispatch(marvisTask);

    expect(h.tasks()).toHaveLength(1);
    expect(h.tasks()[0]).toMatchObject({
      id: marvisTask.taskId,
      pinnedMember: 'marvis',
      status: 'claimed',
    });

    await h.emit(ATTENTION_EVENT, {
      type: ATTENTION_EVENT,
      pluginId: 'member-marvis',
      memberId: 'marvis',
      sessionId: marvisTask.sessionId,
      round: 1,
      reason: 'completed',
      title: 'Marvis 已完成',
      body: '第 1 轮完成。',
      taskComplete: true,
    });

    expect(h.tasks()[0]?.status).toBe('accepted');
    expect(h.tasks()[0]?.review?.note).toContain('dispatch_task');
  });

  it('完成事件带上成员这一轮真正说的话：交回正文不能只剩「第 1 轮完成」', async () => {
    const h = await makeHarness();
    await h.dispatch({
      ...marvisTask,
      taskId: 'mcp-marvis-reply',
      sessionId: 'm9-mcp-marvis-reply',
    });

    await h.emit(ATTENTION_EVENT, {
      type: ATTENTION_EVENT,
      pluginId: 'member-marvis',
      memberId: 'marvis',
      sessionId: 'm9-mcp-marvis-reply',
      round: 1,
      reason: 'completed',
      title: 'Marvis 已完成',
      body: '第 1 轮完成。',
      lastReply: '现在是 2026-12-12 17:00（东八区）。',
      taskComplete: true,
    });

    // lastReply 优先：标题加正文里得能看到成员说的那句话。
    expect(JSON.stringify(h.tasks()[0])).toContain('现在是 2026-12-12');
  });

  it('会话关闭却没交回结果：中心那件按进程退出标失联，不再一直挂 queued', async () => {
    const h = await makeHarness();
    await h.dispatch({
      ...marvisTask,
      taskId: 'mcp-marvis-close',
      sessionId: 'm9-mcp-marvis-close',
    });

    await h.emit(ACP_STATE_EVENT, {
      type: ACP_STATE_EVENT,
      pluginId: 'member-marvis',
      memberId: 'marvis',
      sessionId: 'm9-mcp-marvis-close',
      status: 'closed',
    });

    // 46e07f6 起，会话退出没交回结果走 processExited 记失联；本场景没有事先作废，
    // 所以旧的「会话关闭即作废」期望不再适用。已作废的任务本来就不是 claimed，
    // processExited 不会动它，作废优先的那条路不需要改这里。
    expect(h.tasks()[0]?.status).toBe('lost');
    const exited = h.center
      .view()
      .events.filter(
        (item) => item.taskId === 'mcp-marvis-close' && item.kind === 'process_exited',
      );
    expect(String(exited[0]?.text ?? '')).toContain('会话进程退出');
  });
});
