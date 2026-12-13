import { describe, expect, it } from 'vitest';
import { msUntilNextDeadline } from './undo-clock';

describe('撤回中心开着时到期就收按钮', () => {
  it('算最近一个还没到的期限还有多久，到点后再重画一次', () => {
    expect(msUntilNextDeadline([5_000, 2_000, 900], 1_000)).toBe(1_001);
  });

  it('都过期了或没有记录就不用等', () => {
    expect(msUntilNextDeadline([500, 1_000], 1_000)).toBeNull();
    expect(msUntilNextDeadline([], 1_000)).toBeNull();
  });

  it('期限很远时不超过定时器能等的上限', () => {
    expect(msUntilNextDeadline([1_000 + 40 * 24 * 3_600_000], 1_000)).toBe(2_147_483_647);
  });
});
