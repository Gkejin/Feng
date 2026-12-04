import { describe, expect, it } from 'vitest';
import {
  blockedReason,
  claim,
  createCenter,
  publish,
  setPaused,
  type Center,
} from '../../plugins/task-board/center.mjs';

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

describe('任务中心：暂停时排队件的卡住原因写真的', () => {
  it('暂停且依赖没通过：blocked 含依赖编号，不写待恢复安排', () => {
    const center = createCenter();
    const first = published(center, { writeScope: ['a'] });
    const second = published(center, { writeScope: ['b'], dependsOn: [first] });
    expect(setPaused(center, user, true, NOW).ok).toBe(true);
    const reason = blockedReason(center, center.tasks.get(second)!, 'feng');
    expect(reason).toContain(first);
    expect(reason).not.toBe('待恢复安排');
  });

  it('暂停且写范围和进行中的件重叠：blocked 含「占着」，不写待恢复安排', () => {
    const center = createCenter();
    const first = published(center, { title: '改登录按钮', writeScope: ['src/login'] });
    // 先让第一件进入进行中，占着写范围；此刻还没暂停，claim 能领到它。
    const claimed = claim(center, dispatcher, { memberId: 'feng', sessionId: 'feng-s1' }, NOW);
    expect(claimed.ok).toBe(true);
    expect(claimed.task?.id).toBe(first);
    const second = published(center, { title: '改登录样式', writeScope: ['src/login/Button.tsx'] });
    expect(setPaused(center, user, true, NOW).ok).toBe(true);
    const reason = blockedReason(center, center.tasks.get(second)!, 'feng');
    expect(reason).toContain('占着');
    expect(reason).not.toBe('待恢复安排');
  });

  it('暂停且没有别的原因：才回「待恢复安排」', () => {
    const center = createCenter();
    const only = published(center, { writeScope: ['a'] });
    expect(setPaused(center, user, true, NOW).ok).toBe(true);
    expect(blockedReason(center, center.tasks.get(only)!, 'feng')).toBe('待恢复安排');
  });

  it('暂停时 claim 照旧拒领', () => {
    const center = createCenter();
    published(center, { writeScope: ['a'] });
    expect(setPaused(center, user, true, NOW).ok).toBe(true);
    const result = claim(center, dispatcher, { memberId: 'feng', sessionId: 'feng-s1' }, NOW);
    expect(result.ok).toBe(false);
  });
});
