import { describe, expect, it } from 'vitest';
import { createCenterDispatcher } from '../../plugins/dispatch/center-dispatch.mjs';
import { createCenterService } from '../../plugins/task-board/center-service.mjs';

const scheduler = { role: 'scheduler', memberId: 'main-brain' } as const;

interface Removed {
  ok: boolean;
  error?: string;
}

/**
 * 一个最小派活环境：派一件活、作废它、反复走拍，只看作废清理对 removeWorktree 调了几次、报了什么。
 * results 按顺序给每次删副本的结果，用完了重复最后一条。
 */
function setup(results: Removed[]) {
  const clock = 1_000;
  const center = createCenterService({ now: () => clock });
  const attempts: string[] = [];
  const reported: { taskId: string; reason: string; at: number }[] = [];
  let call = 0;
  const dispatcher = createCenterDispatcher({
    center: () => center,
    plan: () => ({ memberId: 'feng', model: 'm-main', fallbacks: [] }),
    freeSlots: () => 3,
    limitOf: () => 3,
    newSessionId: (memberId: string, taskId: string) => `${taskId}-${memberId}-${call}`,
    prepareWorkspace: (task: { id: string }) =>
      Promise.resolve({
        cwd: `D:/副本/${task.id}`,
        worktreePath: `D:/副本/${task.id}`,
        baseCommit: 'base-1',
      }),
    removeWorktree: (task: { id: string }) => {
      attempts.push(task.id);
      const next = results[Math.min(call, results.length - 1)];
      call += 1;
      return Promise.resolve(next);
    },
    start: () => undefined,
    prompt: () => undefined,
    close: () => undefined,
    collectChanges: () => Promise.resolve({ changedFiles: [] }),
    merge: () => Promise.resolve({ ok: true }),
    headOf: () => Promise.resolve('head-1'),
    snapshot: () => Promise.resolve({ head: 'h', dirty: {} }),
    labelOf: (memberId: string) => memberId,
    paused: () => false,
    now: () => clock,
    recordSkipped: (entry: { taskId: string; reason: string; at: number }) => reported.push(entry),
  });
  return {
    center,
    dispatcher,
    attempts,
    reported,
    /** 派活状态里那条停试原因：和界面上报的是同一份。 */
    statusSkipped: () =>
      (dispatcher.skipped() as { taskId: string; reason: string }[]).map((item) => item.reason),
    /** 任务详情里记下的 cleanup 记录文本。 */
    cleanupNotes: () =>
      center
        .view()
        .events.filter(
          (event: { kind: string; text?: string }) =>
            event.kind === 'cleanup' && String(event.text ?? '').includes('没删掉'),
        )
        .map((event: { text?: string }) => String(event.text ?? '')),
  };
}

/** 派一件活、让它拿到工作副本，再作废：从这以后只剩作废清理在动 removeWorktree。 */
async function cancelTask(env: ReturnType<typeof setup>) {
  const published = env.center.publish(scheduler, {
    dispatchNow: true,
    title: '改甲',
    goal: '甲能用',
    repoPath: 'D:/仓库',
    writeScope: ['src'],
    steps: ['改 src/a.ts'],
    verify: '跑单测',
  });
  expect(published.error).toBe('');
  expect(published.task).toBeDefined();
  if (!published.task) throw new Error('派活未返回任务');
  const taskId: string = published.task.id;
  await env.dispatcher.tick();
  env.center.cancel(scheduler, { taskId, reason: '不用做了' });
  return taskId;
}

describe('作废件工作副本删不掉', () => {
  it('第一次删失败就进重试队列，下一拍再删，删掉就出队不再试', async () => {
    const env = setup([
      { ok: false, error: '文件被占用' },
      { ok: false, error: '文件被占用' },
      { ok: true },
    ]);
    const taskId = await cancelTask(env);
    await env.dispatcher.onCenterChanged();
    // 第一次没删掉：没当成就没删，也没报停试，留在队里等下一拍。
    expect(env.attempts).toEqual([taskId, taskId]);
    expect(env.reported).toEqual([]);
    expect(env.cleanupNotes()).toEqual([]);
    // 下一拍接着删，这一拍删掉了：出队，之后再拍也不再删。
    await env.dispatcher.tick();
    expect(env.attempts).toEqual([taskId, taskId, taskId]);
    await env.dispatcher.tick();
    await env.dispatcher.tick();
    expect(env.attempts).toEqual([taskId, taskId, taskId]);
    expect(env.reported).toEqual([]);
  });

  it('同一件连续失败 5 次停试，在派活状态里报一句原因，之后不再空转', async () => {
    const env = setup([{ ok: false, error: '文件被占用' }]);
    const taskId = await cancelTask(env);
    await env.dispatcher.onCenterChanged();
    // 每一拍再试一次，试满 5 次就停。
    for (let round = 0; round < 3; round += 1) await env.dispatcher.tick();
    expect(env.attempts).toHaveLength(5);
    expect(env.reported).toHaveLength(1);
    expect(env.reported[0]?.taskId).toBe(taskId);
    expect(env.reported[0]?.reason).toContain('连续 5 次没删掉');
    expect(env.reported[0]?.reason).toContain('文件被占用');
    // 派活状态和任务详情里都看得到这句原因。
    expect(env.statusSkipped()).toEqual([env.reported[0]?.reason]);
    expect(env.cleanupNotes()).toEqual([env.reported[0]?.reason]);
    // 停试之后不再空转：再拍也不去删、不重复报。
    for (let round = 0; round < 3; round += 1) await env.dispatcher.tick();
    expect(env.attempts).toHaveLength(5);
    expect(env.reported).toHaveLength(1);
  });
});
