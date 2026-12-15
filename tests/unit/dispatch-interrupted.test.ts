import { describe, expect, it } from 'vitest';
import { createCenterDispatcher } from '../../plugins/dispatch/center-dispatch.mjs';
import { createCenterService } from '../../plugins/task-board/center-service.mjs';

/**
 * 关机中断兜底（2026-12-14 用户定）：风或电脑中途关掉，下次开机派活对不上会话的在做件
 * 记成「中断了」，不自动重派、副本不删；用户点「接着做」复用原副本，点「丢掉」（取消）副本一起删。
 * 用真的任务中心服务和真的派活程序，「重启」就是换一个新的派活程序接同一个任务中心。
 */

const scheduler = { role: 'scheduler', memberId: 'main-brain' } as const;
const user = { role: 'user' } as const;

function makeDispatcher(center: ReturnType<typeof createCenterService>, log: string[]) {
  const started: string[] = [];
  const removed: string[] = [];
  const prepared: string[] = [];
  const dispatcher = createCenterDispatcher({
    center: () => center,
    plan: (_card: string, request: { memberId: string }) => ({
      memberId: request.memberId === '' ? 'feng' : request.memberId,
    }),
    freeSlots: () => 3,
    limitOf: () => 3,
    newSessionId: (memberId: string, taskId: string) =>
      `${taskId}-${memberId}-${String(started.length)}`,
    prepareWorkspace: (taskId: string) => {
      prepared.push(taskId);
      return Promise.resolve({
        cwd: `D:/副本/${taskId}`,
        worktreePath: `D:/副本/${taskId}`,
        baseCommit: 'base-1',
      });
    },
    removeWorktree: (task: { id: string }) => {
      removed.push(task.id);
      return Promise.resolve({ ok: true });
    },
    start: (config: Record<string, unknown>) => {
      started.push(String(config['sessionId']));
    },
    prompt: () => undefined,
    close: () => undefined,
    collectChanges: () => Promise.resolve({ changedFiles: [] }),
    merge: () => Promise.resolve({ ok: true }),
    headOf: () => Promise.resolve('head-1'),
    snapshot: () => Promise.resolve({ head: 'h', dirty: {} }),
    labelOf: (memberId: string) => memberId,
    paused: () => false,
    staggerMs: 0,
    now: () => Date.now(),
    log: (line: string) => log.push(line),
  });
  return { dispatcher, started, removed, prepared };
}

function taskOf(center: ReturnType<typeof createCenterService>, id: string) {
  return center.view().tasks.find((task) => task.id === id);
}

/** 派出一件、起会话，再换一个新派活程序（相当于风重启，会话表是空的）跑一拍。 */
async function interruptedTask() {
  const center = createCenterService({});
  const log: string[] = [];
  const published = center.publish(scheduler, {
    dispatchNow: true,
    title: '改甲',
    goal: '甲能用',
    repoPath: 'D:/仓库',
    writeScope: ['src/a.ts'],
    steps: ['改 src/a.ts'],
    verify: '跑单测',
  });
  expect(published.error).toBe('');
  const id = published.task!.id;
  const before = makeDispatcher(center, log);
  await before.dispatcher.tick();
  expect(before.started).toHaveLength(1);
  expect(taskOf(center, id)?.status).toBe('claimed');
  expect(center.act('renew', { role: 'dispatcher' }, { taskId: id, note: '改了一半' }).ok).toBe(
    true,
  );
  before.dispatcher.stop();
  const after = makeDispatcher(center, log);
  await after.dispatcher.onCenterChanged();
  return { center, id, after, log };
}

describe('关机中断：开机标「中断了」，接着做复用副本，丢掉连副本一起收', () => {
  it('重启后对不上会话的在做件：回到排队、记中断，不自动重派，副本不删', async () => {
    const { center, id, after } = await interruptedTask();
    const task = taskOf(center, id);
    expect(task?.status).toBe('open');
    expect(task?.interrupted).toMatchObject({ memberId: 'feng', worktreePath: `D:/副本/${id}` });
    expect(task?.dispatchRequested).toBe(false);
    expect(task?.workspace?.path).toBe(`D:/副本/${id}`);
    expect(task?.blocked.startsWith('中断了：')).toBe(true);
    expect(task?.blockedKind).toBe('interrupted');
    await after.dispatcher.tick();
    await after.dispatcher.onCenterChanged();
    expect(after.started).toHaveLength(0);
    expect(after.removed).toHaveLength(0);
  });

  it('点「接着做」：清掉中断、派活起会话时用原副本，不删掉重建', async () => {
    const { center, id, after } = await interruptedTask();
    // 界面「接着做」走 release，经放回排队那条路进来（同 task-board server 的分派）。
    expect(center.act('requeue', user, { taskId: id, hold: false }).ok).toBe(true);
    const resumed = taskOf(center, id);
    expect(resumed?.interrupted).toBeNull();
    expect(resumed?.dispatchRequested).toBe(true);
    expect(resumed?.resumeWorkspace).toBe(true);
    await after.dispatcher.onCenterChanged();
    expect(after.started).toHaveLength(1);
    expect(after.removed).toHaveLength(0);
    expect(after.prepared).toEqual([id]);
    expect(taskOf(center, id)?.status).toBe('claimed');
  });

  it('主会话 task_reassign 也是接着做；task_cancel 就是丢掉，副本当场删', async () => {
    const first = await interruptedTask();
    expect(first.center.act('reassign', scheduler, { taskId: first.id }).ok).toBe(true);
    expect(taskOf(first.center, first.id)?.resumeWorkspace).toBe(true);

    const second = await interruptedTask();
    expect(
      second.center.act('cancel', scheduler, { taskId: second.id, reason: '中断后丢掉' }).ok,
    ).toBe(true);
    await second.after.dispatcher.onCenterChanged();
    expect(second.after.removed).toEqual([second.id]);
    expect(second.after.started).toHaveLength(0);
    expect(taskOf(second.center, second.id)?.interrupted ?? null).toBeNull();
  });
  it('接着做的那次会话又卡住了：标记跟着清掉，再派换新副本，不让下一位接着用半成品', async () => {
    const { center, id, after } = await interruptedTask();
    expect(center.act('requeue', user, { taskId: id, hold: false }).ok).toBe(true);
    await after.dispatcher.onCenterChanged();
    expect(after.started).toHaveLength(1);
    // 领下就把「接着做」用掉了：标记只管这一次。
    expect(taskOf(center, id)?.resumeWorkspace).toBe(false);
    const stuck = center.act('stuck', { role: 'dispatcher' }, { taskId: id, reason: '卡在甲' });
    expect(stuck.error).toBe('');
    await after.dispatcher.onCenterChanged();
    expect(center.act('reassign', scheduler, { taskId: id, memberId: 'qing' }).error).toBe('');
    await after.dispatcher.onCenterChanged();
    expect(after.started).toHaveLength(2);
    expect(after.removed).toEqual([id]);
  });
});
