// 覆盖：plugins/dispatch/session-registry.mjs、plugins/dispatch/server/run-commands.mjs
import { describe, expect, it } from 'vitest';
import { countRunningSessions } from '../../plugins/dispatch/concurrency.mjs';

// 会话登记表没有 .d.mts：照别的单测那样按 URL 动态引，顺手把用到的两个函数标上类型。
const registryUrl = new URL('../../plugins/dispatch/session-registry.mjs', import.meta.url).href;
const { releaseFinishedDirectSessions, sessionStartAnswer, waitSessionStartConfirm } =
  (await import(registryUrl)) as {
    releaseFinishedDirectSessions: (options: Record<string, unknown>) => {
      sessionId: string;
      memberId: string;
      taskId: string;
    }[];
    sessionStartAnswer: (options: Record<string, unknown>) => {
      started?: boolean;
      failed?: boolean;
      reason?: string;
    };
    waitSessionStartConfirm: (options: Record<string, unknown>) => Promise<{
      ok: boolean;
      reason?: string;
    }>;
  };

/** t2101 交回以后还活着的会话（Antigravity 上限 1，这一条一直占着名额）。 */
function runningRow(sessionId: string, memberId: string, status = 'running') {
  return { sessionId, memberId, status };
}

describe('派活会话起没起来的确认', () => {
  it('上一件交回后直派会话让出名额，同一成员排着的下一件才排得到空位', () => {
    // 12-11 的现场：t2101 交回了，m9-t2101 的 agy acp 进程还活着，在跑表里仍记 running。
    const runningSessions = [runningRow('m9-t2101', 'antigravity')];
    const directSessions = new Map([['m9-t2101', { taskId: 't2101', memberId: 'antigravity' }]]);
    const statusById = new Map([
      ['t2101', 'accepted'],
      ['t2105', 'claimed'],
    ]);
    // 修复前：名额一直被占着，t2105 只能排进待派队列，队里没人取。
    expect(countRunningSessions(runningSessions, 'antigravity')).toBe(1);

    const released = releaseFinishedDirectSessions({
      runningSessions,
      directSessions,
      taskStatusOf: (taskId: string) => statusById.get(taskId) ?? '',
    });

    expect(released).toEqual([{ sessionId: 'm9-t2101', memberId: 'antigravity', taskId: 't2101' }]);
    expect(runningSessions[0]?.status).toBe('closed');
    expect(directSessions.size).toBe(0);
    // 名额让出来了，t2105 这一拍才派得出去。
    expect(countRunningSessions(runningSessions, 'antigravity')).toBe(0);
  });

  it('中心把这件放回队里（状态排队中、领取记录清空）：旧会话让出名额', () => {
    // reassign、requeue、会话失败退回以后，中心那件回到 open、claim 清空：
    // 旧会话已经不在做这件，再占着名额的话成员满额时新活和重派都卡在队里（t2146）。
    const runningSessions = [runningRow('m9-t2206', 'antigravity')];
    const directSessions = new Map([['m9-t2206', { taskId: 't2206', memberId: 'antigravity' }]]);
    const released = releaseFinishedDirectSessions({
      runningSessions,
      directSessions,
      taskStatusOf: () => 'open',
      claimSessionOf: () => '',
    });
    expect(released).toEqual([{ sessionId: 'm9-t2206', memberId: 'antigravity', taskId: 't2206' }]);
    expect(runningSessions[0]?.status).toBe('closed');
    expect(directSessions.size).toBe(0);
    expect(countRunningSessions(runningSessions, 'antigravity')).toBe(0);
  });

  it('排队中但领取记录还写着这条会话：不算离手，名额照占', () => {
    // 只看状态不看领取记录会把刚发布、还没标成在做的会话当场放掉：两样一起才算得准。
    const runningSessions = [runningRow('m9-t2207', 'antigravity')];
    const directSessions = new Map([['m9-t2207', { taskId: 't2207', memberId: 'antigravity' }]]);
    const released = releaseFinishedDirectSessions({
      runningSessions,
      directSessions,
      taskStatusOf: () => 'open',
      claimSessionOf: () => 'm9-t2207',
    });
    expect(released).toEqual([]);
    expect(directSessions.has('m9-t2207')).toBe(true);
    expect(countRunningSessions(runningSessions, 'antigravity')).toBe(1);
  });

  it('任务中心还记着这件在做，会话不许让位', () => {
    const runningSessions = [runningRow('m9-t2105', 'antigravity')];
    const directSessions = new Map([['m9-t2105', { taskId: 't2105', memberId: 'antigravity' }]]);
    const released = releaseFinishedDirectSessions({
      runningSessions,
      directSessions,
      taskStatusOf: () => 'claimed',
    });
    expect(released).toEqual([]);
    expect(directSessions.has('m9-t2105')).toBe(true);
    expect(countRunningSessions(runningSessions, 'antigravity')).toBe(1);
  });

  it('首条被丢、会话一直没在跑：确认失败，带着派活写下的原因', () => {
    const probes = [{}, {}, { failed: true, reason: '会话 m9-t2105 没起来，后面排队的首条不再发' }];
    let seen = 0;
    return waitSessionStartConfirm({
      timeoutMs: 5,
      pollMs: 1,
      sleep: () => Promise.resolve(),
      now: () => 0,
      probe: () => probes[Math.min(seen++, probes.length - 1)] ?? {},
    }).then((result: { ok: boolean; reason?: string }) => {
      expect(result.ok).toBe(false);
      expect(result.reason).toBe('会话 m9-t2105 没起来，后面排队的首条不再发');
      expect(seen).toBe(3);
    });
  });

  it('到点没收到会话在跑的回执：报派出去没起来，带上等了多久', async () => {
    const result = await waitSessionStartConfirm({
      timeoutMs: 3,
      pollMs: 1,
      sleep: () => Promise.resolve(),
      now: () => 0,
      probe: () => ({}),
    });
    expect(result.ok).toBe(false);
    expect(String(result.reason)).toContain('派出去没起来');
  });

  it('重派后不再认上一次派活留下的失败记录', () => {
    const stale = [
      { taskId: 't2116', memberId: 'antigravity', reason: '上一次派活没起来', at: 1_000 },
    ];
    // 12-11 07:57 重派：新会话还在起来，旧那次的失败记录不该当场把它判成没起来。
    expect(
      sessionStartAnswer({
        sessionId: 'm9-t2116',
        taskId: 't2116',
        sinceMs: 5_000,
        failures: stale,
        runningSessions: [runningRow('m9-t2116', 'antigravity')],
      }),
    ).toEqual({ started: true });
    // 这一次真没起来（记录写在这回派活之后）：带着原因回，调用方照旧放回队里。
    expect(
      sessionStartAnswer({
        sessionId: 'm9-t2116',
        taskId: 't2116',
        sinceMs: 5_000,
        failures: [...stale, { taskId: 't2116', reason: '会话 m9-t2116 没起来', at: 6_000 }],
        runningSessions: [],
      }),
    ).toEqual({ failed: true, reason: '会话 m9-t2116 没起来' });
  });

  it('领着这件的是另起的会话：这条旧会话让出名额', () => {
    const runningSessions = [runningRow('m9-t2116', 'antigravity')];
    const directSessions = new Map([['m9-t2116', { taskId: 't2116', memberId: 'antigravity' }]]);
    const released = releaseFinishedDirectSessions({
      runningSessions,
      directSessions,
      taskStatusOf: () => 'claimed',
      claimSessionOf: () => 'm9-t2116-b',
    });
    expect(released).toEqual([{ sessionId: 'm9-t2116', memberId: 'antigravity', taskId: 't2116' }]);
    expect(countRunningSessions(runningSessions, 'antigravity')).toBe(0);
  });

  it('总等待对齐 120 秒：报错写从派出去算起实际等了多久', async () => {
    let clock = 0;
    const result = await waitSessionStartConfirm({
      // 先等掉的 60 秒加上这一轮再等 60 秒：一共 120 秒，报错照总时长写。
      elapsedMs: 60_000,
      timeoutMs: 60_000,
      pollMs: 1,
      sleep: () => {
        clock += 500;
      },
      now: () => clock,
      probe: () => ({}),
    });
    expect(result.ok).toBe(false);
    expect(String(result.reason)).toContain('等了 120 秒');
  });

  it('会话报到在跑就算起来了，不再干等', async () => {
    const probes = [{}, { started: true }];
    let seen = 0;
    const result = await waitSessionStartConfirm({
      timeoutMs: 60_000,
      pollMs: 1,
      sleep: () => Promise.resolve(),
      now: () => 0,
      probe: () => probes[Math.min(seen++, probes.length - 1)] ?? {},
    });
    expect(result.ok).toBe(true);
    expect(seen).toBe(2);
  });
});
