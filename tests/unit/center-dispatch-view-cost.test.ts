import { describe, expect, it, vi } from 'vitest';
import { createCenterDispatcher } from '../../plugins/dispatch/center-dispatch.mjs';
import { createCenter, viewCenter, type CenterTask } from '../../plugins/task-board/center.mjs';

const NOW = 1_700_000_000_000;

/** 造一件已通过且改动已并回的任务：多数已通过那一档，字段够 viewCenter 和派活读。 */
function acceptedTask(i: number): CenterTask {
  return {
    id: `t${i}`,
    parentId: '',
    title: `任务 ${i}`,
    goal: '',
    repoPath: '',
    writeScope: [],
    readOnly: true,
    steps: [],
    verify: '',
    stopWhen: '',
    notes: '',
    dependsOn: [],
    order: i,
    pinnedMember: '',
    sessionPolicy: 'auto',
    taskType: '',
    status: 'accepted',
    version: 1,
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
    createdAt: NOW - 1_000,
    updatedAt: NOW,
    startedAt: null,
    finishedAt: NOW,
    segmentStartedAt: null,
    activeMs: 0,
    merge: { status: 'merged', error: '', at: NOW, attempts: 0 },
    usage: {
      input: 0,
      contextSize: 0,
      cost: 0,
      currency: '',
      tokenReported: false,
      costReported: false,
      estimated: false,
    },
  };
}

function manyTasks(count: number): CenterTask[] {
  return Array.from({ length: count }, (_, index) => acceptedTask(index + 1));
}

/** 假中心：view() 走真实的 viewCenter，并数一拍里取了多少次整份视图。 */
function setup(paused: boolean) {
  const state = createCenter({ tasks: manyTasks(2_500), seq: 2_500, paused: false });
  let viewCalls = 0;
  const center = {
    view: () => {
      viewCalls += 1;
      return viewCenter(state, NOW);
    },
    /** 暂停时的轻量取法：只按编号/状态取，不深拷贝整表，不算进整表拷贝次数。 */
    lightView: () =>
      [...state.tasks.values()].map((task) => ({
        id: task.id,
        status: task.status,
        claim: task.claim,
        leaseLeftMs: task.claim == null ? null : Math.max(0, task.claim.leaseUntil - NOW),
      })),
  };
  const noop = () => undefined;
  const dispatcher = createCenterDispatcher({
    center: () => center,
    now: () => NOW,
    paused: () => paused,
    close: noop,
    prompt: noop,
    log: noop,
    setTimeout: () => ({ dispose: noop }),
    clearTimeout: noop,
    newSessionId: () => 's-new',
    snapshot: () => ({ head: '', dirty: {} }),
    headOf: () => '',
    start: () => ({ ok: true }),
    prepareWorkspace: () => ({ ok: true }),
    plan: () => ({ memberId: 'feng', fallbacks: [] }),
    freeSlots: () => 0,
    limitOf: () => 3,
    labelOf: (id: string) => id,
    magpieReachable: () => true,
    memorySlots: () => 8,
    runningSessionIds: () => new Set<string>(),
    recordSkipped: noop,
    removeWorktree: () => ({ ok: true }),
    merge: () => ({ ok: true }),
  });
  return { dispatcher, viewCalls: () => viewCalls };
}

describe('派活一拍的整份视图开销', () => {
  it('2500 件（多数已通过）：一拍只取一次整份视图，不反复深拷贝', async () => {
    const env = setup(false);
    await env.dispatcher.tick();
    expect(env.viewCalls()).toBe(1);
  });

  it('暂停时一拍不取整份视图：零深拷贝', async () => {
    const env = setup(true);
    await env.dispatcher.tick();
    expect(env.viewCalls()).toBe(0);
  });

  it('viewCenter 已结束件浅拷贝：2500 件全通过时零次逐件 JSON 深拷贝，字段仍齐全', () => {
    const state = createCenter({ tasks: manyTasks(2_500), seq: 2_500, paused: false });
    const spy = vi.spyOn(JSON, 'stringify');
    const view = viewCenter(state, NOW);
    const deepCopies = spy.mock.calls.filter(([value]) => {
      return (
        value !== null &&
        typeof value === 'object' &&
        !Array.isArray(value) &&
        Object.hasOwn(value as object, 'id') &&
        Object.hasOwn(value as object, 'status')
      );
    }).length;
    spy.mockRestore();
    expect(view.tasks).toHaveLength(2_500);
    expect(deepCopies).toBe(0);
    expect(view.tasks[0]).toMatchObject({ id: 't1', status: 'accepted', statusLabel: '已完成' });
  });
});
