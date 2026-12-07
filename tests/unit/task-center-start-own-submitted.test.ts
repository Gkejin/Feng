import { describe, expect, it } from 'vitest';
import type { Actor } from '../../plugins/task-board/center.mjs';
import {
  claim,
  createCenter,
  publish,
  startBySelf,
  submit,
} from '../../plugins/task-board/center.mjs';

const NOW = 1_000;
const SCHEDULER: Actor = { role: 'scheduler' };
const DISPATCHER: Actor = { role: 'dispatcher' };
const REPO = 'D:/仓库';

type Center = ReturnType<typeof createCenter>;

/** 发一件写范围明确、没依赖的活；A 写单文件、B 写它所在的目录，两份范围判撞。 */
function publishTask(center: Center, id: string, writeScope: string[]): void {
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
      repoPath: REPO,
      writeScope,
    },
    NOW,
  );
  expect(result.ok).toBe(true);
}

/** 派活领走 A 再交回，A 停在待验收；submission.memberId 与 lastMemberId 都记做 who。 */
function claimAndSubmit(center: Center, id: string, who: string): void {
  const sessionId = `${id}-${who}-s1`;
  const claimed = claim(center, DISPATCHER, { taskId: id, memberId: who, sessionId }, NOW + 1);
  expect(claimed.ok).toBe(true);
  const submitted = submit(center, DISPATCHER, { taskId: id, summary: '交了' }, NOW + 2);
  expect(submitted.ok).toBe(true);
  expect(center.tasks.get(id)?.status).toBe('submitted');
  expect(center.tasks.get(id)?.submission?.memberId).toBe(who);
}

describe('主助手开工：自己交了还没验收的件不拦自己，别人的照旧拦', () => {
  it('同一个 who 交了 A 未验收，写范围重叠的 B 能开工', () => {
    const center = createCenter();
    publishTask(center, 'own-a', ['src/shared/a.ts']);
    publishTask(center, 'own-b', ['src/shared']);
    claimAndSubmit(center, 'own-a', 'feng');

    const started = startBySelf(center, SCHEDULER, { taskId: 'own-b', who: 'feng' }, NOW + 3);
    expect(started.ok).toBe(true);
    expect(center.tasks.get('own-b')?.status).toBe('claimed');
    expect(center.tasks.get('own-b')?.claim?.memberId).toBe('feng');
  });

  it('换一个 who 开 B 照旧被 A 拦住', () => {
    const center = createCenter();
    publishTask(center, 'other-a', ['src/shared/a.ts']);
    publishTask(center, 'other-b', ['src/shared']);
    claimAndSubmit(center, 'other-a', 'feng');

    const started = startBySelf(center, SCHEDULER, { taskId: 'other-b', who: 'claude' }, NOW + 3);
    expect(started.ok).toBe(false);
    expect(started.error).toContain('占着');
    expect(center.tasks.get('other-b')?.status).toBe('open');
  });

  it('A 还在进行中时，同一个 who 开 B 照旧被拦', () => {
    const center = createCenter();
    publishTask(center, 'claimed-a', ['src/shared/a.ts']);
    publishTask(center, 'claimed-b', ['src/shared']);
    const claimed = claim(
      center,
      DISPATCHER,
      { taskId: 'claimed-a', memberId: 'feng', sessionId: 'claimed-a-s1' },
      NOW + 1,
    );
    expect(claimed.ok).toBe(true);

    const started = startBySelf(center, SCHEDULER, { taskId: 'claimed-b', who: 'feng' }, NOW + 3);
    expect(started.ok).toBe(false);
    expect(started.error).toContain('占着');
    expect(center.tasks.get('claimed-b')?.status).toBe('open');
  });

  it('交回记录没写成员、只留下 lastMemberId 时，同一个 who 照旧放行', () => {
    const center = createCenter();
    publishTask(center, 'last-a', ['src/shared/a.ts']);
    publishTask(center, 'last-b', ['src/shared']);
    claimAndSubmit(center, 'last-a', 'feng');
    Object.assign(center.tasks.get('last-a')?.submission ?? {}, { memberId: '' });
    expect(center.tasks.get('last-a')?.lastMemberId).toBe('feng');

    const started = startBySelf(center, SCHEDULER, { taskId: 'last-b', who: 'feng' }, NOW + 3);
    expect(started.ok).toBe(true);
    expect(center.tasks.get('last-b')?.status).toBe('claimed');
  });
});
