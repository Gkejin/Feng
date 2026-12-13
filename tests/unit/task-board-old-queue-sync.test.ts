import { describe, expect, it } from 'vitest';
import { parseTaskBoardEvent } from '../../packages/contracts/src/m9.ts';
import type { CenterTask } from '../../plugins/task-board/center.mjs';

const stateUrl = new URL('../../plugins/task-board/state.mjs', import.meta.url).href;
const stateModule = (await import(stateUrl)) as {
  createTaskBoardState: () => object;
  queueTask: (state: object, payload: Record<string, unknown>) => void;
  finishTask: (state: object, payload: Record<string, unknown>) => void;
  viewState: (state: object) => unknown;
};

const serverUrl = new URL('../../plugins/task-board/server/index.mjs', import.meta.url).href;
const { default: applyServer } = (await import(serverUrl)) as {
  default: (ctx: unknown, resources: unknown) => unknown;
};

const scheduler = { role: 'scheduler', memberId: 'main-brain' } as const;

/** 造一件中心任务的快照：状态机要用的字段给全，够 center-service 载入就行。 */
function record(
  id: string,
  status: CenterTask['status'],
  extra: Partial<CenterTask> = {},
): CenterTask {
  return {
    id,
    parentId: '',
    title: `任务 ${id}`,
    goal: `做完 ${id}`,
    repoPath: '',
    writeScope: [],
    readOnly: false,
    steps: [`改 ${id}`],
    verify: '跑相关单测',
    stopWhen: '',
    notes: '',
    dependsOn: [],
    order: 1,
    pinnedMember: '',
    sessionPolicy: 'auto',
    taskType: '功能',
    version: 0,
    versionNote: '',
    attempt: 0,
    failures: [],
    claim: null,
    lastMemberId: '',
    lastSessionId: '',
    submission: null,
    review: null,
    stuckReason: '',
    cancelReason: '',
    createdAt: 1_700_000_000_000,
    updatedAt: 1_700_000_000_000,
    startedAt: null,
    finishedAt: null,
    segmentStartedAt: null,
    activeMs: 0,
    usage: {
      input: 0,
      contextSize: 0,
      cost: 0,
      currency: '',
      tokenReported: false,
      costReported: false,
      estimated: false,
    },
    status,
    ...extra,
  };
}

type Handler = (payload: unknown) => void;

/** 发出去的回执和旧表都从真实的 task-board/state 里看：这一段测的是 emitState 里的收口。 */
interface EmittedState {
  state: {
    tasks: { id: string; status: string }[];
    center: { lastResult: Record<string, unknown> };
  };
}

interface Harness {
  handler: Handler;
  states: EmittedState[];
}

/** 起插件，存档里放给定的中心件；旧表从 task-board/command 的 queue 命令塞。 */
function setupServer(tasks: CenterTask[]): Harness {
  const states: EmittedState[] = [];
  let handler: Handler = () => undefined;
  const ctx = {
    on(event: string, listener: Handler) {
      if (event === 'task-board/command') handler = listener;
      return () => undefined;
    },
    emit(event: string, payload: Record<string, unknown>) {
      if (event === 'task-board/state') states.push(payload as unknown as EmittedState);
    },
    effect(fn: () => (() => void) | void) {
      fn();
    },
    fs: () => undefined,
    'settings:service': { all: () => ({ values: {} }) },
    'task-center:store': {
      load: () => ({ meta: null, tasks, skipped: [] }),
      recentEvents: () => [],
      save: () => undefined,
    },
  };
  const resources = {
    timer: {
      setInterval: () => ({ dispose: () => undefined }),
      setTimeout: () => ({ dispose: () => undefined }),
    },
  };
  void applyServer(ctx, resources);
  return { handler: (payload) => handler(payload), states };
}

/** 旧表塞一件同编号的：跟派活插件发 op='queue' 走同一条路。 */
function queueOld(h: Harness, taskId: string) {
  h.handler({
    op: 'queue',
    taskId,
    title: `任务 ${taskId}`,
    memberIds: ['fake-member'],
    text: `把 ${taskId} 改好`,
  });
}

function lastResultOf(h: Harness): Record<string, unknown> {
  return h.states.at(-1)!.state.center.lastResult;
}

function oldStatusOf(h: Harness, taskId: string): string | undefined {
  return h.states.at(-1)!.state.tasks.find((task) => task.id === taskId)?.status;
}

describe('中心动作走到终态时，旧派活队列同编号那件跟着收口', () => {
  it('中心 accept 通过后，旧表同编号那件从 queued 变 completed', () => {
    const h = setupServer([record('t-a', 'open')]);
    queueOld(h, 't-a');
    expect(oldStatusOf(h, 't-a')).toBe('queued');

    h.handler({
      op: 'center',
      action: 'accept',
      actor: scheduler,
      input: { taskId: 't-a', note: '提交 6b6c197' },
    });

    expect(lastResultOf(h)).toMatchObject({ action: 'accept', ok: true, error: '' });
    expect(oldStatusOf(h, 't-a')).toBe('done');
  });

  it('中心 cancel 作废后，旧表同编号那件从 queued 变 completed', () => {
    const h = setupServer([record('t-c', 'open')]);
    queueOld(h, 't-c');
    expect(oldStatusOf(h, 't-c')).toBe('queued');

    h.handler({
      op: 'center',
      action: 'cancel',
      input: { taskId: 't-c', reason: '需求变了' },
    });

    expect(lastResultOf(h)).toMatchObject({ action: 'cancel', ok: true });
    expect(oldStatusOf(h, 't-c')).toBe('done');
  });

  it('旧表没有同编号时，中心 accept 照常通过、旧表不变', () => {
    const h = setupServer([record('t-x', 'open')]);
    // 旧表只有另一件，没有 t-x。
    queueOld(h, 't-other');
    const before = h.states.at(-1)!.state.tasks;

    h.handler({
      op: 'center',
      action: 'accept',
      actor: scheduler,
      input: { taskId: 't-x', note: '提交 6b6c197' },
    });

    expect(lastResultOf(h)).toMatchObject({ action: 'accept', ok: true, error: '' });
    expect(h.states.at(-1)!.state.tasks.find((task) => task.id === 't-x')).toBeUndefined();
    expect(h.states.at(-1)!.state.tasks).toEqual(before);
  });

  it('收口成完成后，快照能被契约解析，旧表那条是 done', () => {
    const h = setupServer([record('t-d', 'open')]);
    queueOld(h, 't-d');
    h.handler({
      op: 'center',
      action: 'accept',
      actor: scheduler,
      input: { taskId: 't-d', note: '提交 6b6c197' },
    });

    expect(lastResultOf(h)).toMatchObject({ action: 'accept', ok: true, error: '' });
    const parsed = parseTaskBoardEvent({
      type: 'task-board/state',
      pluginId: 'task-board',
      state: h.states.at(-1)!.state,
    });
    expect(parsed).not.toBeNull();
    const tasks = (parsed as unknown as { state: { tasks: { id: string; status: string }[] } })
      .state.tasks;
    expect(tasks.find((task) => task.id === 't-d')?.status).toBe('done');
  });

  it('收口成失败后，快照能被契约解析，旧表那条是 cancelled', () => {
    const state = stateModule.createTaskBoardState();
    stateModule.queueTask(state, { taskId: 't-f', title: '任务 t-f', memberIds: ['fake-member'] });
    stateModule.finishTask(state, { taskId: 't-f', ok: false, failureReason: '没做完' });

    const parsed = parseTaskBoardEvent({
      type: 'task-board/state',
      pluginId: 'task-board',
      state: stateModule.viewState(state),
    });
    expect(parsed).not.toBeNull();
    const tasks = (parsed as unknown as { state: { tasks: { id: string; status: string }[] } })
      .state.tasks;
    expect(tasks.find((task) => task.id === 't-f')?.status).toBe('cancelled');
  });
});
