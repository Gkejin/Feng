import { describe, expect, it } from 'vitest';
import type { Actor } from '../../plugins/task-board/center.mjs';
import {
  claim,
  createCenter,
  edit,
  publish,
  release,
  requeue,
  viewCenter,
} from '../../plugins/task-board/center.mjs';

const NOW = 1_000;
const SCHEDULER: Actor = { role: 'scheduler' };
const DISPATCHER: Actor = { role: 'dispatcher' };
const USER: Actor = { role: 'user' };

type Center = ReturnType<typeof createCenter>;

/** 发布一件写得完整的只读活：不待拆、没依赖，能直接领。 */
function publishTask(center: Center, id: string): void {
  const result = publish(
    center,
    SCHEDULER,
    {
      id,
      title: `${id} 的活`,
      goal: `${id} 的活`,
      steps: ['照做'],
      verify: '看一遍',
      taskType: '派活',
      readOnly: true,
    },
    NOW,
  );
  expect(result.ok).toBe(true);
}

/** 派活领走，再由右栏「停下」放回：放回时带 hold，件停在队里。 */
function claimThenHold(center: Center, id: string): void {
  const claimed = claim(
    center,
    DISPATCHER,
    { taskId: id, memberId: 'feng', sessionId: `${id}-s1` },
    NOW + 1,
  );
  expect(claimed.ok).toBe(true);
  const requeued = requeue(
    center,
    DISPATCHER,
    { taskId: id, reason: '右栏停下，放回队里', hold: true },
    NOW + 2,
  );
  expect(requeued.ok).toBe(true);
}

describe('停下的件停在队里：held 不被自动派，点「接着派」才清', () => {
  it('停下放回的件记 held：派活不领它，原因写清等接着派', () => {
    const center = createCenter();
    publishTask(center, 'hold-1');
    claimThenHold(center, 'hold-1');

    const task = center.tasks.get('hold-1');
    expect(task?.status).toBe('open');
    expect(task?.held).toBe(true);
    // 右栏那一行照 blocked 配短句：停着的原因就是这句，别的系统也按它跳过。
    const row = viewCenter(center, NOW + 3).tasks.find((item) => item.id === 'hold-1');
    expect(row?.blocked).toBe('已停下，点「派出」再派');
    // 停下顺带清掉派出记号：再开工要有人重新点名派。
    expect(task?.dispatchRequested).toBe(false);

    const again = claim(
      center,
      DISPATCHER,
      { taskId: 'hold-1', memberId: 'feng', sessionId: 'hold-1-s2' },
      NOW + 4,
    );
    expect(again.ok).toBe(false);
    expect(again.error).toContain('已停下');
    // 领不走：还停在队里，没被当成能派的活重做。
    expect(center.tasks.get('hold-1')?.status).toBe('open');
    expect(center.tasks.get('hold-1')?.held).toBe(true);
  });

  it('点「接着派」清掉停住后照常能派', () => {
    const center = createCenter();
    publishTask(center, 'hold-2');
    claimThenHold(center, 'hold-2');

    const released = release(center, USER, { taskId: 'hold-2' }, NOW + 5);
    expect(released.ok).toBe(true);
    expect(center.tasks.get('hold-2')?.held).toBe(false);
    expect(center.tasks.get('hold-2')?.dispatchRequested).toBe(true);
    expect(viewCenter(center, NOW + 6).tasks.find((item) => item.id === 'hold-2')?.blocked).toBe(
      '',
    );

    const claimed = claim(
      center,
      DISPATCHER,
      { taskId: 'hold-2', memberId: 'feng', sessionId: 'hold-2-s2' },
      NOW + 7,
    );
    expect(claimed.ok).toBe(true);
    expect(center.tasks.get('hold-2')?.status).toBe('claimed');
  });

  it('非 user 角色调 release 被拒，停住还在', () => {
    const center = createCenter();
    publishTask(center, 'hold-3');
    claimThenHold(center, 'hold-3');

    for (const actor of [SCHEDULER, DISPATCHER]) {
      const denied = release(center, actor, { taskId: 'hold-3' }, NOW + 8);
      expect(denied.ok).toBe(false);
      expect(denied.error).toContain('不能做这件事');
    }
    expect(center.tasks.get('hold-3')?.held).toBe(true);
  });

  it('改任务清掉停住，改完就能派', () => {
    const center = createCenter();
    publishTask(center, 'hold-4');
    claimThenHold(center, 'hold-4');

    const edited = edit(
      center,
      SCHEDULER,
      { taskId: 'hold-4', note: '补一句补充', changes: { notes: '只改这一行' } },
      NOW + 9,
    );
    expect(edited.ok).toBe(true);
    expect(center.tasks.get('hold-4')?.held).toBe(false);

    const claimed = claim(
      center,
      DISPATCHER,
      { taskId: 'hold-4', memberId: 'feng', sessionId: 'hold-4-s2' },
      NOW + 10,
    );
    expect(claimed.ok).toBe(true);
    expect(center.tasks.get('hold-4')?.status).toBe('claimed');
  });
});
