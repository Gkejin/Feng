import { describe, expect, it } from 'vitest';
import { createCenterDispatcher } from '../../plugins/dispatch/center-dispatch.mjs';
import { createCenterService } from '../../plugins/task-board/center-service.mjs';
import type { CenterTask } from '../../plugins/task-board/center.mjs';

const NOW = 1_700_000_000_000;
const SESSION = 'm9-t2140';
const TASK_ID = 't2140';
const noop = () => undefined;
const dispatcherActor = { role: 'dispatcher' } as const;

/** 一件派出去 40 分钟没人续租的活：没报过平安，看门狗按租约到期报警。 */
function leaseExpiredTask(): CenterTask {
  return {
    id: TASK_ID,
    parentId: '',
    title: '租约到期的活',
    goal: '',
    repoPath: '',
    writeScope: [],
    readOnly: true,
    steps: [],
    verify: '',
    stopWhen: '',
    notes: '',
    dependsOn: [],
    order: 1,
    pinnedMember: '',
    sessionPolicy: 'auto',
    taskType: '',
    status: 'claimed',
    version: 1,
    versionNote: '',
    attempt: 0,
    failures: [],
    claim: {
      memberId: 'feng',
      sessionId: SESSION,
      claimEpoch: 1,
      version: 1,
      claimedAt: NOW - 40 * 60_000,
      leaseUntil: NOW - 1_000,
      lastRealAt: NOW - 40 * 60_000,
      bySelf: false,
      worktreePath: '',
    },
    lastMemberId: '',
    lastSessionId: '',
    submission: null,
    review: null,
    stuckReason: '',
    cancelReason: '',
    createdAt: NOW - 40 * 60_000,
    updatedAt: NOW - 40 * 60_000,
    startedAt: NOW - 40 * 60_000,
    finishedAt: null,
    segmentStartedAt: NOW - 40 * 60_000,
    activeMs: 0,
    merge: null,
    usage: {
      input: 0,
      contextSize: 0,
      cost: 0,
      currency: '',
      tokenReported: false,
      costReported: false,
      estimated: false,
    },
  } as unknown as CenterTask;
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

/** 真任务中心（真 sweep、真 watchAlert、真 watchDecision）加真派活：不注入任何假预警。 */
function setup() {
  const mem = memoryStore([leaseExpiredTask()]);
  let now = NOW;
  const center = createCenterService({ store: mem.store, now: () => now, backgroundTasks: false });
  const dispatcher = createCenterDispatcher({
    center: () => center,
    now: () => now,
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
  const entry = {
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
  };
  dispatcher.sessions.set(SESSION, entry);
  /** 拨表：顺手把续租时刻跟到这一刻，免得派活这一拍先替它报平安、把租约续上。 */
  const advance = (ms: number) => {
    now += ms;
    entry.renewedAt = now;
  };
  const alertOf = () => center.view().tasks.find((task) => task.id === TASK_ID)?.claim?.watchAlert;
  return { center, dispatcher, mem, advance, alertOf };
}

describe('租约到期：看门狗和派活报同一件事只写一次', () => {
  it('看门狗先报：5 分钟静默期里派活每一拍都不覆写、不重报，过了静默期才再提醒一次', async () => {
    const env = setup();
    env.center.sweep();
    expect(env.mem.saves()).toBe(1);
    expect(env.mem.watchEvents()).toHaveLength(1);
    expect(env.alertOf()).toMatchObject({ kind: 'lease_expired', reason: 'lease_expired' });

    // 5 分钟静默期里派活每拍都走到 reclaimLost：不覆写写盘、不追加事件、不涨提醒次数。
    for (let step = 0; step < 8; step += 1) {
      env.advance(30_000);
      await env.dispatcher.tick();
    }
    expect(env.mem.saves()).toBe(1);
    expect(env.mem.watchEvents()).toHaveLength(1);
    expect(env.alertOf()).toMatchObject({
      kind: 'lease_expired',
      reason: 'lease_expired',
      repeatCount: 1,
    });

    // 静默期过了派活照常再提醒一次：证明上面没写盘是因为「静默期里已报过」，不是这条路不报了。
    env.advance(2 * 60_000);
    await env.dispatcher.tick();
    expect(env.mem.saves()).toBe(2);
    expect(env.mem.watchEvents()).toHaveLength(2);
    expect(env.alertOf()).toMatchObject({
      kind: 'lease_expired',
      reason: 'lease_expired',
      repeatCount: 2,
    });
  });

  it('上级对租约预警下了「接着等」：派活这一拍不把它冲掉', async () => {
    const env = setup();
    env.center.sweep();
    const decided = env.center.watchDecision(dispatcherActor, {
      taskId: TASK_ID,
      decision: 'continue',
      extendMs: 10 * 60_000,
    });
    expect(decided.ok).toBe(true);
    const extended = env.alertOf();
    expect(extended).toMatchObject({ kind: 'lease_expired', snoozeUntil: NOW + 10 * 60_000 });
    const savesAfterDecision = env.mem.saves();
    const eventsAfterDecision = env.mem.watchEvents().length;

    for (let step = 0; step < 6; step += 1) {
      env.advance(30_000);
      await env.dispatcher.tick();
    }
    // 顺延还在（NOW + 10 分钟），派活一拍都没覆写：kind 没换成别的叫法，顺延时刻也没被冲掉。
    expect(env.mem.saves()).toBe(savesAfterDecision);
    expect(env.mem.watchEvents()).toHaveLength(eventsAfterDecision);
    expect(env.alertOf()).toMatchObject({
      kind: 'lease_expired',
      reason: 'lease_expired',
      snoozeUntil: NOW + 10 * 60_000,
      repeatCount: 1,
    });
  });

  it('派活先报：报的也是 lease_expired，看门狗这一拍不再写第二遍', async () => {
    const env = setup();
    await env.dispatcher.tick();
    expect(env.mem.saves()).toBe(1);
    expect(env.mem.watchEvents()).toHaveLength(1);
    expect(env.alertOf()).toMatchObject({ kind: 'lease_expired', reason: 'lease_expired' });

    env.center.sweep();
    expect(env.mem.saves()).toBe(1);
    expect(env.mem.watchEvents()).toHaveLength(1);
    expect(env.alertOf()).toMatchObject({
      kind: 'lease_expired',
      reason: 'lease_expired',
      repeatCount: 1,
    });
  });
});
