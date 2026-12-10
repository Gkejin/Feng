// 覆盖：plugins/dispatch/session-registry.mjs、plugins/dispatch/server/run-commands.mjs
import { describe, expect, it } from 'vitest';
import { countRunningSessions } from '../../plugins/dispatch/concurrency.mjs';

// 会话登记表没有 .d.mts：照别的单测那样按 URL 动态引，顺手把用到的两个函数标上类型。
const registryUrl = new URL('../../plugins/dispatch/session-registry.mjs', import.meta.url).href;
const { releaseFinishedDirectSessions, waitSessionStartConfirm } = (await import(registryUrl)) as {
  releaseFinishedDirectSessions: (options: Record<string, unknown>) => {
    sessionId: string;
    memberId: string;
    taskId: string;
  }[];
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
