import { describe, expect, it } from 'vitest';
import {
  accept,
  claim,
  createCenter,
  LEASE_MS,
  processExited,
  publish,
  renew,
  SELF_LEASE_MS,
  snapshotOf,
  startBySelf,
  sweep,
  type Center,
} from '../../plugins/task-board/center.mjs';

const scheduler = { role: 'scheduler', memberId: 'main-brain' } as const;
const dispatcher = { role: 'dispatcher' } as const;
const NOW = 1_000_000;

function leaf(extra: Record<string, unknown> = {}) {
  return {
    title: '改登录页',
    goal: '登录按钮点了有反应',
    repoPath: 'D:/仓库',
    writeScope: ['src/login'],
    steps: ['改 src/login/Button.tsx 的点击处理', '跑单测'],
    verify: 'npx vitest run src/login',
    ...extra,
  };
}

function published(center: Center, extra: Record<string, unknown> = {}) {
  const result = publish(center, scheduler, leaf(extra), NOW);
  expect(result.error).toBe('');
  return result.task!.id;
}

describe('任务中心：自做件续租和失联件验收', () => {
  it('自做件被派活续租后租期仍是 4 小时', () => {
    const center = createCenter();
    const id = published(center);
    expect(startBySelf(center, scheduler, { taskId: id, who: '主助手' }, NOW).error).toBe('');
    expect(center.tasks.get(id)?.claim?.leaseUntil).toBe(NOW + SELF_LEASE_MS);

    const renewedAt = NOW + 60_000;
    expect(renew(center, dispatcher, { taskId: id }, renewedAt).ok).toBe(true);
    expect(center.tasks.get(id)?.claim?.leaseUntil).toBe(renewedAt + SELF_LEASE_MS);
    // 再过半小时也没到自做件的租期，别被看门狗缩成失联、放开文件。
    expect(sweep(center, renewedAt + LEASE_MS + 1).changed).toEqual([]);
    expect(center.tasks.get(id)?.status).toBe('claimed');
  });

  it('自做件失联后 note 带提交号直接验收，不用先 task_start', () => {
    const center = createCenter();
    const id = published(center);
    startBySelf(center, scheduler, { taskId: id, who: '主助手' }, NOW);
    const lostAt = NOW + SELF_LEASE_MS + 1;
    expect(sweep(center, lostAt).changed).toEqual([id]);
    expect(center.tasks.get(id)?.lastClaim).toMatchObject({ bySelf: true, memberId: '主助手' });

    // 存档读回来仍认得出是自做件。
    const reloaded = createCenter(snapshotOf(center));
    const result = accept(reloaded, scheduler, { taskId: id, note: '提交 abc1234' }, lostAt + 1);
    expect(result.error).toBe('');
    expect(result.events[0]?.text).toContain('失联后按提交号验收');
    expect(reloaded.tasks.get(id)?.status).toBe('accepted');
    expect(reloaded.tasks.get(id)?.doneBySelf).toBe(true);
  });

  it('成员件失联后 note 带提交号直接验收', () => {
    const center = createCenter();
    const id = published(center);
    expect(claim(center, dispatcher, { memberId: 'feng', sessionId: 'feng-s1' }, NOW).ok).toBe(
      true,
    );
    expect(processExited(center, dispatcher, { taskId: id, reason: '窗口被关' }, NOW + 1).ok).toBe(
      true,
    );
    expect(center.tasks.get(id)?.status).toBe('lost');
    expect(center.tasks.get(id)?.lastClaim).toMatchObject({ bySelf: false, memberId: 'feng' });

    const result = accept(
      center,
      scheduler,
      { taskId: id, note: '成员已提交，提交 def5678' },
      NOW + 2,
    );
    expect(result.error).toBe('');
    expect(result.events[0]?.text).toContain('失联后按提交号验收');
    expect(center.tasks.get(id)?.status).toBe('accepted');
    expect(center.tasks.get(id)?.doneBySelf).toBe(false);
  });

  it('失联件 note 没提交号仍不能验收：文件路径不算提交号', () => {
    const center = createCenter();
    const selfId = published(center);
    startBySelf(center, scheduler, { taskId: selfId, who: '主助手' }, NOW);
    sweep(center, NOW + SELF_LEASE_MS + 1);
    const selfBad = accept(
      center,
      scheduler,
      { taskId: selfId, note: '做完了，改了 src/login/a.ts' },
      NOW + SELF_LEASE_MS + 2,
    );
    expect(selfBad.ok).toBe(false);
    expect(selfBad.error).toContain('失联');
    expect(center.tasks.get(selfId)?.status).toBe('lost');

    const memberTask = published(center, { writeScope: ['docs/说明.md'] });
    claim(center, dispatcher, { memberId: 'feng', sessionId: 'feng-s2' }, NOW);
    processExited(center, dispatcher, { taskId: memberTask, reason: '会话关了' }, NOW + 1);
    const memberBad = accept(
      center,
      scheduler,
      { taskId: memberTask, note: '做完了，没写提交号' },
      NOW + 2,
    );
    expect(memberBad.ok).toBe(false);
    expect(memberBad.error).toContain('提交号');
    expect(center.tasks.get(memberTask)?.status).toBe('lost');
  });
});
