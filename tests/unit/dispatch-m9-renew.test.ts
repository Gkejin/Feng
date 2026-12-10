import { describe, expect, it } from 'vitest';
import { createCenterDispatcher } from '../../plugins/dispatch/center-dispatch.mjs';
import { createCenterService } from '../../plugins/task-board/center-service.mjs';
import type { CenterTask } from '../../plugins/task-board/center.mjs';

const NOW = 1_700_000_000_000;
const TASK_ID = 't2082';
const SESSION = `m9-${TASK_ID}`;
const LEASE_MS = 30 * 60_000;

/** 一件经 dispatch_task 派出、正被 m9 会话领着的活：租约 30 分钟，动静帧来自成员。 */
function claimedTask(): CenterTask {
  return {
    id: TASK_ID,
    parentId: '',
    title: '把说明书改好',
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
      memberId: 'antigravity',
      sessionId: SESSION,
      claimEpoch: 1,
      version: 1,
      claimedAt: NOW,
      leaseUntil: NOW + LEASE_MS,
      lastRealAt: NOW,
      heartbeatAt: NOW,
      bySelf: false,
      worktreePath: '',
    },
    lastMemberId: 'antigravity',
    lastSessionId: SESSION,
    submission: null,
    review: null,
    stuckReason: '',
    cancelReason: '',
    createdAt: NOW,
    updatedAt: NOW,
    startedAt: NOW,
    finishedAt: null,
    segmentStartedAt: NOW,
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
  } as CenterTask;
}

/** 内存存档：记下写盘的事件，看预警报了几次。 */
function memoryStore(task: CenterTask) {
  const rows = new Map<string, CenterTask>([[task.id, { ...task }]]);
  let metaRev = 1;
  const events: Record<string, unknown>[] = [];
  return {
    store: {
      load: () => ({
        meta: { paused: false },
        tasks: [...rows.values()].map((row) => ({ ...row })),
        taskRevs: {},
        metaRev,
        skipped: [],
      }),
      recentEvents: () => events,
      save: (changed: CenterTask[], _meta: unknown, incoming: Record<string, unknown>[]) => {
        for (const row of changed) rows.set(row.id, row);
        metaRev += 1;
        events.push(...incoming);
        return { ok: true };
      },
    },
    watchEvents: () => events.filter((item) => item['kind'] === 'watch_alert'),
  };
}

function setup() {
  let nowMs = NOW;
  const task = claimedTask();
  const mem = memoryStore(task);
  const center = createCenterService({
    store: mem.store,
    now: () => nowMs,
    backgroundTasks: false,
  });
  const noop = () => undefined;
  const dispatcher = createCenterDispatcher({
    center: () => center,
    now: () => nowMs,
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
    plan: () => ({ memberId: 'antigravity', fallbacks: [] }),
    freeSlots: () => 0,
    limitOf: () => 0,
    labelOf: (id: string) => id,
    magpieReachable: () => true,
    recordSkipped: noop,
    removeWorktree: () => ({ ok: true }),
    merge: () => ({ ok: true }),
  });
  return {
    dispatcher,
    center,
    mem,
    now: () => nowMs,
    advance(ms: number) {
      nowMs += ms;
    },
    task(): CenterTask {
      return center.view().tasks.find((item) => item.id === TASK_ID) as CenterTask;
    },
  };
}

describe('m9 直派会话有动静/还活着就续租', () => {
  it('连续 40 分钟每分钟有动静：租约一直不到期、不报预警', () => {
    const env = setup();
    // 复现 dispatch_task 直派对不上派活登记：sessions 表里没有这条会话。
    expect(env.dispatcher.sessions.has(SESSION)).toBe(false);

    for (let minute = 1; minute <= 40; minute += 1) {
      env.advance(60_000);
      env.dispatcher.onUpdate({
        sessionId: SESSION,
        memberId: 'antigravity',
        kind: minute % 2 === 0 ? 'thought' : 'tool_call',
        text: '在干活',
      });
      const task = env.task();
      // 看得见的结果：租约一直被推后，40 分钟里没有一秒到期。
      expect(Number(task.claim?.leaseUntil)).toBeGreaterThan(env.now());
      expect(env.mem.watchEvents()).toHaveLength(0);
    }
  });

  it('停止动静 30 分钟后报一次，续租不清掉刚报的预警', async () => {
    const env = setup();
    // 先动 10 分钟，让续租登记建起来。
    for (let minute = 1; minute <= 10; minute += 1) {
      env.advance(60_000);
      env.dispatcher.onUpdate({
        sessionId: SESSION,
        memberId: 'antigravity',
        kind: 'thought',
        text: '在干活',
      });
    }
    // 停止动静 31 分钟：租约到期，看门狗报一次。
    env.advance(31 * 60_000);
    await env.dispatcher.tick();
    expect(env.mem.watchEvents()).toHaveLength(1);
    expect(env.task().claim?.watchAlert?.kind).toBe('lease_timeout');

    // 又有动静：续上租，但刚报的预警留着，不重复报。
    env.advance(60_000);
    env.dispatcher.onUpdate({
      sessionId: SESSION,
      memberId: 'antigravity',
      kind: 'thought',
      text: '又动了',
    });
    expect(env.task().claim?.watchAlert?.kind).toBe('lease_timeout');
    await env.dispatcher.tick();
    expect(env.mem.watchEvents()).toHaveLength(1);
  });
});
