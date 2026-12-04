import { describe, expect, it } from 'vitest';
import { createCenterDispatcher } from '../../plugins/dispatch/center-dispatch.mjs';
import { createCenterService } from '../../plugins/task-board/center-service.mjs';

const dispatchUrl = new URL('../../plugins/dispatch/server/index.mjs', import.meta.url).href;
const { default: applyDispatch } = (await import(dispatchUrl)) as {
  default: (ctx: unknown, resources: unknown) => Promise<unknown>;
};

const COMMAND_EVENT = 'dispatch/command';
const ACP_COMMAND_EVENT = 'acp/command';
const NOTICE_EVENT = 'dispatch/notice';
const WORKTREES_COMMAND_EVENT = 'worktrees/command';
const WORKTREES_STATE_EVENT = 'worktrees/state';
const WORKTREE_TASK_ID = 'center-task-1';
const WORKTREE_PATH = 'D:/副本/center-task-1';

type Listener = (payload: Record<string, unknown>) => void | Promise<void>;

interface HarnessEvent {
  readonly event: string;
  readonly payload: Record<string, unknown>;
}

interface Harness {
  readonly events: HarnessEvent[];
  dispatch(payload: Record<string, unknown>): Promise<void>;
  emit(event: string, payload: Record<string, unknown>): Promise<void>;
}

function makeWorktreeStore(): Record<string, unknown> {
  const rows = [
    {
      id: 'wt-1',
      taskId: WORKTREE_TASK_ID,
      worktreePath: WORKTREE_PATH,
      memberId: 'fake-member',
    },
  ];
  return {
    list: () => rows.map((row) => ({ ...row })),
    getById: (id: string) => rows.find((row) => row.id === id) ?? null,
    getByTask: (taskId: string) => rows.find((row) => row.taskId === taskId) ?? null,
  };
}

async function makeHarness(): Promise<Harness> {
  const listeners = new Map<string, Listener[]>();
  const events: HarnessEvent[] = [];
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
    'worktrees:store': makeWorktreeStore(),
  };
  const resources = {
    dataDir: '/data/dispatch',
    pluginDir: '/plugins/dispatch',
    timer: { setInterval: () => ({ dispose: () => undefined }) },
  };
  await applyDispatch(ctx, resources);
  return {
    events,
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
  };
}

function opsOf(events: HarnessEvent[], event: string, op: string): Record<string, unknown>[] {
  return events
    .filter((item) => item.event === event && item.payload['op'] === op)
    .map((item) => item.payload);
}

function noticesOf(events: HarnessEvent[]): Record<string, unknown>[] {
  return events.filter((item) => item.event === NOTICE_EVENT).map((item) => item.payload);
}

function checkpointLabels(events: HarnessEvent[]): unknown[] {
  return opsOf(events, WORKTREES_COMMAND_EVENT, 'checkpoint').map((item) => item['label']);
}

function dispatchPayload(taskId: string, withWorktree: boolean): Record<string, unknown> {
  return {
    taskId,
    sessionId: `m9-${taskId}`,
    memberId: 'fake-member',
    title: `任务 ${taskId}`,
    text: '检查工作副本',
    ...(withWorktree ? { worktree: 'wt-1' } : {}),
  };
}

describe('dispatch/server 发话前给工作副本打检查点', () => {
  it('发话前打一条检查点，标签记「第 1 轮开始前」，命令排在 prompt 前面', async () => {
    const harness = await makeHarness();

    await harness.dispatch(dispatchPayload('task-1', true));

    const checkpoints = opsOf(harness.events, WORKTREES_COMMAND_EVENT, 'checkpoint');
    expect(checkpoints).toHaveLength(1);
    expect(checkpoints[0]).toMatchObject({ taskId: WORKTREE_TASK_ID, label: '第 1 轮开始前' });
    const checkpointAt = harness.events.findIndex(
      (item) => item.event === WORKTREES_COMMAND_EVENT && item.payload['op'] === 'checkpoint',
    );
    const promptAt = harness.events.findIndex(
      (item) => item.event === ACP_COMMAND_EVENT && item.payload['op'] === 'prompt',
    );
    expect(promptAt).toBeGreaterThan(checkpointAt);
  });

  it('同一件活每发一轮话轮数就涨一，不同的活各记各的', async () => {
    const harness = await makeHarness();

    await harness.dispatch(dispatchPayload('task-1', true));
    await harness.dispatch(dispatchPayload('task-1', true));
    await harness.dispatch(dispatchPayload('task-2', true));

    expect(checkpointLabels(harness.events)).toEqual([
      '第 1 轮开始前',
      '第 2 轮开始前',
      '第 1 轮开始前',
    ]);
  });

  it('检查点没打上：发一条通知说没打上，话照常发', async () => {
    const harness = await makeHarness();

    await harness.dispatch(dispatchPayload('task-1', true));

    // 打不上也不挡活：worktrees 还没回帧，话已经发出去了。
    expect(opsOf(harness.events, ACP_COMMAND_EVENT, 'prompt')).toHaveLength(1);

    await harness.emit(WORKTREES_STATE_EVENT, {
      state: { op: 'checkpoint', errors: ['git 快照失败'] },
    });

    const failed = noticesOf(harness.events).filter((item) => item['kind'] === 'checkpoint_failed');
    expect(failed).toHaveLength(1);
    expect(String(failed[0]?.['message'])).toContain('第 1 轮开始前');
    expect(String(failed[0]?.['message'])).toContain('git 快照失败');
  });

  it('检查点打上了：回帧不产生通知', async () => {
    const harness = await makeHarness();

    await harness.dispatch(dispatchPayload('task-1', true));
    await harness.emit(WORKTREES_STATE_EVENT, { state: { op: 'checkpoint', errors: [] } });

    expect(
      noticesOf(harness.events).filter((item) => item['kind'] === 'checkpoint_failed'),
    ).toHaveLength(0);
  });

  it('不在工作副本里干活的成员不打点：话照发，没有 checkpoint 命令', async () => {
    const harness = await makeHarness();

    await harness.dispatch(dispatchPayload('task-plain', false));

    expect(opsOf(harness.events, WORKTREES_COMMAND_EVENT, 'checkpoint')).toHaveLength(0);
    expect(opsOf(harness.events, ACP_COMMAND_EVENT, 'prompt')).toHaveLength(1);
  });
});

describe('任务中心续聊发话', () => {
  it('退回续聊时带上任务号和工作副本路径，让发话方先打检查点', async () => {
    const center = createCenterService({ now: () => 1_000 });
    const prompts: Record<string, unknown>[] = [];
    let startedSessionId = '';
    const dispatcher = createCenterDispatcher({
      center: () => center,
      plan: () => ({ memberId: 'feng', model: 'm-main', fallbacks: [] }),
      freeSlots: () => 3,
      limitOf: () => 3,
      newSessionId: (memberId: string, taskId: string) => `center-${taskId}-${memberId}`,
      // 工作副本要带起点提交：派活规则不给起点提交就不开工（25e8a21 起），不补上这件根本派不出去。
      prepareWorkspace: () =>
        Promise.resolve({
          cwd: WORKTREE_PATH,
          worktreePath: WORKTREE_PATH,
          targetBranch: 'main',
          baseCommit: 'base-1',
        }),
      start: (config: Record<string, unknown>) => {
        startedSessionId = String(config['sessionId']);
      },
      prompt: (payload: Record<string, unknown>) => {
        prompts.push({ ...payload });
      },
      close: () => undefined,
      // 改了范围外的文件：交上去被退回，同一会话接着说。
      collectChanges: () => Promise.resolve({ changedFiles: ['package.json'] }),
      merge: () => Promise.resolve({ ok: true }),
      headOf: () => Promise.resolve('head-1'),
      snapshot: () => Promise.resolve({ head: 'h', dirty: {} }),
      paused: () => false,
      now: () => 1_000,
    });
    const published = center.publish(
      { role: 'scheduler', memberId: 'main-brain' },
      {
        title: '改甲',
        goal: '甲能用',
        repoPath: 'D:/仓库',
        writeScope: ['src'],
        steps: ['改 src/a.ts'],
        verify: '跑单测',
      },
    );
    const taskId = String(published.task?.id);

    await dispatcher.tick();
    expect(startedSessionId).not.toBe('');
    dispatcher.onUpdate({ sessionId: startedSessionId, kind: 'message', round: 1, text: '改好了' });
    await dispatcher.onAttention({
      sessionId: startedSessionId,
      reason: 'completed',
      title: '',
      body: '',
    });

    expect(prompts).toHaveLength(1);
    expect(prompts[0]).toMatchObject({ taskId, worktreePath: WORKTREE_PATH });
    expect(String(prompts[0]?.['text'])).toContain('退回');
  });
});
