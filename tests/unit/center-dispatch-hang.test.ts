import { describe, expect, it } from 'vitest';
import { createCenterDispatcher } from '../../plugins/dispatch/center-dispatch.mjs';
import { createCenterService } from '../../plugins/task-board/center-service.mjs';
import type { CenterTask } from '../../plugins/task-board/center.mjs';

const NOW = 1_700_000_000_000;
const SESSION = 'm9-t2000';
const TASK_ID = 't2000';
const dispatcherActor = { role: 'dispatcher' } as const;

/** 造一件已通过且改动已并回的任务：字段够 viewCenter 和派活读，用来把库堆到 2000 件。 */
function baseTask(i: number): CenterTask {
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

/** 唯一没做完的那件：已领走、租约早已到期、还没报过预警。 */
function expiredTask(): CenterTask {
  return {
    ...baseTask(2000),
    status: 'claimed',
    finishedAt: null,
    segmentStartedAt: NOW - 40 * 60_000,
    startedAt: NOW - 40 * 60_000,
    claim: {
      memberId: 'feng',
      sessionId: SESSION,
      claimEpoch: 1,
      version: 1,
      claimedAt: NOW - 40 * 60_000,
      leaseUntil: NOW - 1_000,
      heartbeatAt: NOW - 35 * 60_000,
      lastRealAt: NOW - 35 * 60_000,
      bySelf: false,
      worktreePath: '',
    },
  } as CenterTask;
}

/** 内存存档：数写盘次数和 watch_alert 事件数，替掉 SQLite 只看结果。 */
function memoryStore(tasks: CenterTask[]) {
  const rows = new Map<string, CenterTask>(tasks.map((task) => [task.id, { ...task }]));
  let metaRev = 1;
  const events: Record<string, unknown>[] = [];
  let saves = 0;
  return {
    store: {
      load: () => ({
        meta: { paused: false },
        tasks: [...rows.values()].map((task) => ({ ...task })),
        taskRevs: {},
        metaRev,
        skipped: [],
      }),
      recentEvents: () => events,
      save: (changed: CenterTask[], _meta: unknown, incoming: Record<string, unknown>[]) => {
        saves += 1;
        for (const task of changed) rows.set(task.id, task);
        metaRev += 1;
        events.push(...incoming);
        return { ok: true };
      },
    },
    saves: () => saves,
    watchEvents: () => events.filter((item) => item['kind'] === 'watch_alert'),
  };
}

function setup() {
  const tasks = [...Array.from({ length: 1999 }, (_, index) => baseTask(index + 1)), expiredTask()];
  const mem = memoryStore(tasks);
  const center = createCenterService({ store: mem.store, now: () => NOW });
  const noop = () => undefined;
  const dispatcher = createCenterDispatcher({
    center: () => center,
    now: () => NOW,
    paused: () => false,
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
    limitOf: () => 0,
    labelOf: (id: string) => id,
    magpieReachable: () => true,
    recordSkipped: noop,
    removeWorktree: () => ({ ok: true }),
    merge: () => ({ ok: true }),
  });
  // 派活会话表里登记这条会话：不然它会被当成没会话跟着的孤儿先放回队里。
  dispatcher.sessions.set(SESSION, {
    taskId: TASK_ID,
    memberId: 'feng',
    sessionId: SESSION,
    renewedAt: NOW,
    pausedAt: 0,
    waitingAt: 0,
    busy: true,
    seenRunning: false,
    settling: false,
    version: 1,
    reviewAt: 0,
  });
  return { dispatcher, center, mem };
}

describe('租约到期预警不再一拍一写盘', () => {
  it('2000 件里一件租约到期，连跑 20 拍：只报一次、只写一次盘、只多一条事件', async () => {
    const env = setup();
    for (let i = 0; i < 20; i += 1) await env.dispatcher.tick();
    expect(env.mem.saves()).toBe(1);
    expect(env.mem.watchEvents()).toHaveLength(1);
    const alert = env.center.view().tasks.find((task) => task.id === TASK_ID)?.claim?.watchAlert;
    expect(alert?.repeatCount).toBe(1);
    // 叫法和任务中心看门狗（sweep.mjs）一致：都是 lease_expired，两边才不会来回覆写。
    expect(alert).toMatchObject({ kind: 'lease_expired', reason: 'lease_expired' });
  });

  it('同种同因连报三次还在静默期：不写盘、不加事件、提醒次数不涨', () => {
    const env = setup();
    const input = {
      taskId: TASK_ID,
      kind: 'lease_expired',
      reason: 'lease_expired',
      detail: '会话叫停或租约到期，已报上级定夺',
      since: NOW,
    };
    env.center.watchAlert(dispatcherActor, input);
    env.center.watchAlert(dispatcherActor, input);
    env.center.watchAlert(dispatcherActor, input);
    expect(env.mem.saves()).toBe(1);
    expect(env.mem.watchEvents()).toHaveLength(1);
    expect(
      env.center.view().tasks.find((task) => task.id === TASK_ID)?.claim?.watchAlert?.repeatCount,
    ).toBe(1);
  });
});
