import { describe, expect, it } from 'vitest';
import { claim, createCenter, publish, watchAlert, watchDecision } from '../center.mjs';

const scheduler = { role: 'scheduler', memberId: 'main-brain' };
const dispatcher = { role: 'dispatcher' };
const user = { role: 'user' };
const executor = { role: 'executor', memberId: 'feng', sessionId: 'feng-s1' };
const NOW = 1_000_000;

/** 一件已经派给成员、并且已经挂上看门狗预警的活：界面用户从这里点处置。 */
function claimedWatch() {
  const center = createCenter();
  const published = publish(
    center,
    scheduler,
    {
      title: '改登录页',
      goal: '登录按钮点了有反应',
      repoPath: 'D:/仓库',
      writeScope: ['src/login'],
      steps: ['改 src/login/Button.tsx 的点击处理', '跑单测'],
      verify: 'npx vitest run src/login',
    },
    NOW,
  );
  expect(published.error).toBe('');
  const id = published.task.id;
  expect(claim(center, dispatcher, { memberId: 'feng', sessionId: 'feng-s1' }, NOW).ok).toBe(true);
  watchAlert(center, executor, { taskId: id, kind: 'hung', reason: 'heartbeat_90s' }, NOW + 1);
  return { center, id };
}

describe('看门狗处置放行用户身份', () => {
  it('用户点继续等：顺延预警，事件写明是用户下的', () => {
    const { center, id } = claimedWatch();
    const result = watchDecision(
      center,
      user,
      { taskId: id, decision: 'continue', extendMs: 2 * 60_000, reason: '还在跑' },
      NOW + 2,
    );
    expect(result.ok).toBe(true);
    expect(result.error).toBe('');
    expect(result.events.map((item) => item.kind)).toEqual(['watch_decision']);
    expect(result.events[0]?.actor).toBe('user');
    expect(result.events[0]?.text).toContain('用户');
    expect(center.tasks.get(id)?.claim?.watchAlert).toMatchObject({
      notifiedAt: NOW + 2,
      snoozeUntil: NOW + 2 + 2 * 60_000,
    });
  });

  it('用户点停命令、停会话：写进递增指令，事件写明是用户下的', () => {
    const { center, id } = claimedWatch();
    const stopped = watchDecision(
      center,
      user,
      { taskId: id, decision: 'stop_command', guidance: '停掉当前命令' },
      NOW + 3,
    );
    expect(stopped.ok).toBe(true);
    expect(center.tasks.get(id)?.claim?.watchCommand).toEqual({
      seq: 1,
      action: 'stop_command',
      guidance: '停掉当前命令',
      issuedAt: NOW + 3,
    });
    expect(stopped.events[0]?.actor).toBe('user');
    expect(stopped.events[0]?.text).toContain('用户');
    expect(stopped.events[0]?.text).toContain('停命令');

    const ended = watchDecision(
      center,
      user,
      { taskId: id, decision: 'stop_session', guidance: '收掉会话', requeue: true },
      NOW + 5,
    );
    expect(ended.ok).toBe(true);
    expect(center.tasks.get(id)?.claim?.watchCommand).toMatchObject({
      seq: 2,
      action: 'stop_session',
      requeue: true,
    });
    expect(ended.events[0]?.actor).toBe('user');
    expect(ended.events[0]?.text).toContain('用户');
  });

  it('成员身份仍被拒：执行下不了看门狗指令，指令和预警都不动', () => {
    const { center, id } = claimedWatch();
    const result = watchDecision(
      center,
      executor,
      { taskId: id, decision: 'stop_session' },
      NOW + 6,
    );
    expect(result.ok).toBe(false);
    expect(result.error).toContain('执行');
    expect(result.events).toEqual([]);
    expect(center.tasks.get(id)?.claim?.watchCommand).toBeUndefined();
    expect(center.tasks.get(id)?.claim?.watchAlert).toMatchObject({ notifiedAt: NOW + 1 });
  });

  it('调度和派活照旧能下', () => {
    const { center, id } = claimedWatch();
    expect(
      watchDecision(center, scheduler, { taskId: id, decision: 'stop_command' }, NOW + 7).ok,
    ).toBe(true);
    expect(
      watchDecision(center, dispatcher, { taskId: id, decision: 'stop_session' }, NOW + 8).ok,
    ).toBe(true);
    expect(center.tasks.get(id)?.claim?.watchCommand).toMatchObject({ seq: 2 });
  });
});
