import { describe, expect, it } from 'vitest';
import { runningCountOf, runningTasksByMember } from './member-running';

describe('设置页成员「正在干 N 件」', () => {
  it('任务中心里风有 2 件在做、会话计数是 0 时显示 2', () => {
    const counts = runningTasksByMember([
      { status: 'claimed', claimMemberId: 'feng' },
      { status: 'claimed', claimMemberId: 'feng' },
      { status: 'open', claimMemberId: '' },
      { status: 'submitted', claimMemberId: 'feng' },
      { status: 'claimed', claimMemberId: 'feng', container: true },
      { status: 'claimed', claimMemberId: 'marvis' },
    ]);
    expect(counts).toEqual({ feng: 2, marvis: 1 });
    expect(runningCountOf(0, counts['feng'])).toBe(2);
  });

  it('会话数更大时用会话数；任务中心没有这个成员时照会话数', () => {
    expect(runningCountOf(3, 1)).toBe(3);
    expect(runningCountOf(1, undefined)).toBe(1);
  });
});
