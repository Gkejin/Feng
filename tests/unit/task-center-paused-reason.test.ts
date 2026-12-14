import { describe, expect, it } from 'vitest';
import {
  AWAIT_DISPATCH,
  blockedReason,
  claim,
  createCenter,
  publish,
  propose,
  reassign,
  release,
  reopen,
  requeue,
  cancel,
  stuck,
  viewCenter,
  type Center,
} from '../../plugins/task-board/center.mjs';

/**
 * 任务中心不自动派（2026-12-14）：成员只在点名派时开工。件上的「派出」记号（dispatchRequested）
 * 谁能记、谁会清；排队原因照旧写真原因，不再有「待恢复安排」。
 */

const scheduler = { role: 'scheduler', memberId: 'main-brain' } as const;
const dispatcher = { role: 'dispatcher' } as const;
const user = { role: 'user' } as const;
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

function published(center: Center, extra: Record<string, unknown> = {}): string {
  const result = publish(center, scheduler, leaf(extra), NOW);
  expect(result.error).toBe('');
  return result.task!.id;
}

function requested(center: Center, id: string): boolean {
  return center.tasks.get(id)?.dispatchRequested === true;
}

describe('任务中心：发布只排队，点名派才记「派出」', () => {
  it('发布不带 dispatchNow 只排队；带了才记派出；视图照样带出这个记号', () => {
    const center = createCenter();
    const queued = published(center, { writeScope: ['a'] });
    const sent = published(center, { writeScope: ['b'], dispatchNow: true });
    expect(requested(center, queued)).toBe(false);
    expect(requested(center, sent)).toBe(true);
    const view = viewCenter(center, NOW);
    expect(view.tasks.find((task) => task.id === queued)?.dispatchRequested).toBe(false);
    expect(view.tasks.find((task) => task.id === sent)?.dispatchRequested).toBe(true);
    // 视图不再带整个任务中心的暂停：没有这个开关了。
    expect('paused' in view).toBe(false);
  });

  it('成员递的方案不能顺带派出：proposal 的 dispatchNow 不算', () => {
    const center = createCenter();
    // 成员身份的类型不在 ActorRole 里（d.mts 只列了调度这几种），照状态机真认的写法传。
    const member = { role: 'member', memberId: 'feng' } as unknown as typeof scheduler;
    const result = propose(center, member, leaf({ dispatchNow: true }), NOW);
    expect(result.ok).toBe(true);
    expect(result.task?.dispatchRequested).toBe(false);
    expect(AWAIT_DISPATCH).toBe('等主助手或你派');
  });

  it('用户点「派出」：排队的记上派出；派过的再点回报已派出；不在排队的不给派', () => {
    const center = createCenter();
    const id = published(center, { writeScope: ['a'] });
    const first = release(center, user, { taskId: id }, NOW);
    expect(first.ok).toBe(true);
    expect(requested(center, id)).toBe(true);
    const again = release(center, user, { taskId: id }, NOW);
    expect(again.ok).toBe(false);
    expect(again.error).toContain('已经派出');
    const done = cancel(center, scheduler, { taskId: id, reason: '不做了' }, NOW);
    expect(done.ok).toBe(true);
    expect(release(center, user, { taskId: id }, NOW).ok).toBe(false);
  });

  it('停下放回清掉派出，派活自己放回（会话没了）留着；点「派出」再记上', () => {
    const center = createCenter();
    const id = published(center, { writeScope: ['a'], dispatchNow: true });
    expect(
      claim(center, dispatcher, { memberId: 'feng', sessionId: 's1', taskId: id }, NOW).ok,
    ).toBe(true);
    expect(
      requeue(center, dispatcher, { taskId: id, memberId: 'feng', sessionId: 's1' }, NOW).ok,
    ).toBe(true);
    expect(requested(center, id)).toBe(true);
    expect(
      claim(center, dispatcher, { memberId: 'feng', sessionId: 's2', taskId: id }, NOW).ok,
    ).toBe(true);
    const held = requeue(
      center,
      dispatcher,
      { taskId: id, memberId: 'feng', sessionId: 's2', hold: true },
      NOW,
    );
    expect(held.ok).toBe(true);
    expect(center.tasks.get(id)?.held).toBe(true);
    expect(requested(center, id)).toBe(false);
    expect(blockedReason(center, center.tasks.get(id)!, '')).toContain('派出');
    expect(release(center, user, { taskId: id }, NOW).ok).toBe(true);
    expect(center.tasks.get(id)?.held).toBe(false);
    expect(requested(center, id)).toBe(true);
  });

  it('换人、放回排队算点名派；重新打开只回到排队', () => {
    const center = createCenter();
    const id = published(center, { writeScope: ['a'] });
    expect(
      claim(center, dispatcher, { memberId: 'feng', sessionId: 's1', taskId: id }, NOW).ok,
    ).toBe(true);
    expect(
      stuck(
        center,
        dispatcher,
        { taskId: id, memberId: 'feng', sessionId: 's1', reason: '卡了' },
        NOW,
      ).ok,
    ).toBe(true);
    expect(reassign(center, scheduler, { taskId: id }, NOW).ok).toBe(true);
    expect(requested(center, id)).toBe(true);
    expect(cancel(center, scheduler, { taskId: id, reason: '先不做' }, NOW).ok).toBe(true);
    expect(reopen(center, user, { taskId: id }, NOW).ok).toBe(true);
    expect(requested(center, id)).toBe(false);
  });

  it('排队原因照写真原因：依赖没过写依赖编号，写范围撞写占着；没别的原因是空串，没有「待恢复安排」', () => {
    const center = createCenter();
    const first = published(center, { title: '改登录按钮', writeScope: ['src/login'] });
    const second = published(center, { writeScope: ['b'], dependsOn: [first] });
    expect(blockedReason(center, center.tasks.get(second)!, 'feng')).toContain(first);
    expect(
      claim(center, dispatcher, { memberId: 'feng', sessionId: 's1', taskId: first }, NOW).ok,
    ).toBe(true);
    const third = published(center, {
      title: '改登录样式',
      writeScope: ['src/login/Button.tsx'],
    });
    expect(blockedReason(center, center.tasks.get(third)!, 'feng')).toContain('占着');
    const free = published(center, { writeScope: ['c'] });
    expect(blockedReason(center, center.tasks.get(free)!, 'feng')).toBe('');
  });
});
