import { describe, expect, it } from 'vitest';
import type { UsageRow } from '../../host/kit/activity-store';
import { capacityLevel, fullestPercent } from './ContextButton';

function row(used: number, size: number): UsageRow {
  return { used, size, cost: null, currency: '', estimated: false, at: 0, reported: true };
}

describe('对话容量按钮（走查第 98 条）', () => {
  it('按钮上的比例取这段对话里最满的成员；谁都没报过回空', () => {
    expect(fullestPercent({ a: row(20, 100), b: row(70, 100) })).toBe(70);
    expect(fullestPercent({})).toBeNull();
  });

  it('八成提醒、九成五告急', () => {
    expect(capacityLevel(null)).toBe('normal');
    expect(capacityLevel(79)).toBe('normal');
    expect(capacityLevel(80)).toBe('warning');
    expect(capacityLevel(95)).toBe('danger');
  });
});
