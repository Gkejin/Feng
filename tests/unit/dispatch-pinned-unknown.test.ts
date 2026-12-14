import { describe, expect, it } from 'vitest';
import { createCenterDispatcher } from '../../plugins/dispatch/center-dispatch.mjs';
import { createCenterService } from '../../plugins/task-board/center-service.mjs';

/**
 * 点名给派活名单外的名字（如 claude-desktop）：任务中心只记一次说明，
 * 之后不再每拍预检、不再冷却重试刷日志；卡片仍是待领，等对方自己领或被改派。
 */

const scheduler = { role: 'scheduler', memberId: 'main-brain' } as const;
/** 派活名单：点名不在这里面的成员就是「名单外的名字」。 */
const ROSTER = ['feng', 'marvis'];

function setup() {
  const clock = 1_000;
  const center = createCenterService({ now: () => clock });
  const started: string[] = [];
  const logs: string[] = [];
  let planCalls = 0;
  let startCalls = 0;

  const taskOf = (taskId: string) =>
    (center.view().tasks as unknown as Record<string, unknown>[]).find(
      (item) => item['id'] === taskId,
    );

  const dispatcher = createCenterDispatcher({
    center: () => center,
    plan(_card: string, request: { memberId: string; duty: Record<string, boolean> }) {
      planCalls += 1;
      const pinned = request.memberId;
      if (pinned !== '' && !ROSTER.includes(pinned)) return null;
      const pick = pinned !== '' ? pinned : ROSTER.find((id) => request.duty[id] !== false);
      return pick === undefined ? null : { memberId: pick, model: 'm-main', fallbacks: [] };
    },
    freeSlots: () => 3,
    limitOf: () => 3,
    newSessionId: (memberId: string, taskId: string) => {
      started.push(memberId);
      return taskId + '-' + memberId + '-' + startCalls;
    },
    prepareWorkspace: () =>
      Promise.resolve({ cwd: 'D:/副本', worktreePath: 'D:/副本', baseCommit: 'base' }),
    removeWorktree: () => Promise.resolve({ ok: true }),
    start: () => {
      startCalls += 1;
    },
    prompt: () => undefined,
    close: () => undefined,
    collectChanges: () => Promise.resolve({ changedFiles: [] }),
    merge: () => Promise.resolve({ ok: true }),
    headOf: () => Promise.resolve('head'),
    snapshot: () => Promise.resolve({ head: 'h', dirty: {} }),
    labelOf: (memberId: string) => memberId,
    paused: () => false,
    now: () => clock,
    log: (line: string) => logs.push(line),
  });

  return {
    center,
    dispatcher,
    started,
    logs,
    taskOf,
    planCalls: () => planCalls,
    startCalls: () => startCalls,
    /** 任务详情里「点名不在名单」这条说明写出的事件。 */
    notesOf: (taskId: string) =>
      (center.view().events as unknown as Record<string, unknown>[]).filter(
        (e) => e['taskId'] === taskId && e['kind'] === 'pinned_missing',
      ),
    claimCalls: (taskId: string) => Number(taskOf(taskId)?.['claimEpoch'] ?? 0),
    async tick(times = 1) {
      for (let i = 0; i < times; i += 1) await dispatcher.tick();
    },
    publish(pinnedMember: string) {
      const result = center.publish(scheduler, {
        dispatchNow: true,
        title: '改甲',
        goal: '甲能用',
        repoPath: '',
        readOnly: true,
        steps: ['改 src/a.ts'],
        verify: '跑单测',
        pinnedMember,
      });
      expect(result.error).toBe('');
      return result.task!.id;
    },
  };
}

describe('点名给名单外成员：只记一次说明，不重试不刷日志，仍是待领', () => {
  it('多拍后只写一条说明、不再预检起会话，任务仍是 open', async () => {
    const env = setup();
    const id = env.publish('claude-desktop');

    await env.tick();
    const firstNotes = env.notesOf(id);
    expect(firstNotes).toHaveLength(1);
    expect(String(firstNotes[0]!['text'])).toContain('claude-desktop');
    expect(String(firstNotes[0]!['text'])).toContain('等对方自己领');
    expect(env.planCalls()).toBe(1);
    expect(env.startCalls()).toBe(0);
    expect(env.claimCalls(id)).toBe(0);
    expect(env.taskOf(id)?.['status']).toBe('open');
    expect((env.taskOf(id)?.['failures'] ?? []) as unknown[]).toHaveLength(0);
    const logsAfterFirst = env.logs.length;

    // 再跑十拍：说明不重复、不再预检、不再起会话、不再写日志，状态仍 open。
    await env.tick(10);
    expect(env.notesOf(id)).toHaveLength(1);
    expect(env.planCalls()).toBe(1);
    expect(env.startCalls()).toBe(0);
    expect(env.claimCalls(id)).toBe(0);
    expect(env.taskOf(id)?.['status']).toBe('open');
    expect(env.logs.length - logsAfterFirst).toBe(0);
  });

  it('点名改成名单里已有的成员后能派出：改过卡重新判', async () => {
    const env = setup();
    const id = env.publish('claude-desktop');
    await env.tick();
    expect(env.notesOf(id)).toHaveLength(1);
    expect(env.startCalls()).toBe(0);

    const edited = env.center.edit(scheduler, {
      taskId: id,
      changes: { pinnedMember: 'marvis' },
      note: '改派给 marvis',
    });
    expect(edited.error).toBe('');
    expect(env.taskOf(id)?.['version']).toBe(2);
    await env.tick();
    expect(env.startCalls()).toBe(1);
    expect(env.started).toEqual(['marvis']);
    expect(env.taskOf(id)?.['status']).toBe('claimed');
    // 改派后不再补记名单外的说明。
    expect(env.notesOf(id)).toHaveLength(1);
  });
});
