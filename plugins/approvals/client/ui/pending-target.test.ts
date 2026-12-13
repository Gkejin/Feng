import { describe, expect, it } from 'vitest';
import { pendingLabel, pendingTarget } from './pending-target';

const card = (approvalId: string, createdAt: number) => ({ approvalId, createdAt });
const plan = (taskId: string, at: number) => ({ taskId, at });

describe('顶栏「待批准 N 件」点了定位哪一件', () => {
  it('多张待批卡取最新的那张', () => {
    expect(pendingTarget([card('a-old', 10), card('a-new', 30), card('a-mid', 20)], [])).toEqual({
      kind: 'card',
      approvalId: 'a-new',
    });
  });

  it('最新的是计划就定位那份计划', () => {
    expect(pendingTarget([card('a1', 10)], [plan('t1', 40)])).toEqual({
      kind: 'plan',
      taskId: 't1',
    });
  });

  it('没有待批时不出按钮', () => {
    expect(pendingTarget([], [])).toBeNull();
  });

  it('读屏名写清点了做什么', () => {
    expect(pendingLabel(3)).toBe('待批准 3 件，打开最新一张');
  });
});
