import { describe, expect, it } from 'vitest';
import { heavySlots } from './heavy-command.ts';

const GB = 1024 ** 3;

describe('重活名额按空闲内存', () => {
  it('空闲不到 1.5GB 给 1 个', () => {
    expect(heavySlots({}, 1.5 * GB - 1)).toBe(1);
  });

  it('空闲 1.5GB 到 5GB 给 2 个', () => {
    expect(heavySlots({}, 1.5 * GB)).toBe(2);
    expect(heavySlots({}, 5 * GB - 1)).toBe(2);
  });

  it('空闲 5GB 到 8GB 给 3 个', () => {
    expect(heavySlots({}, 5 * GB)).toBe(3);
    expect(heavySlots({}, 8 * GB - 1)).toBe(3);
  });

  it('空闲 8GB 以上给 4 个', () => {
    expect(heavySlots({}, 8 * GB)).toBe(4);
    expect(heavySlots({}, 16 * GB)).toBe(4);
  });

  it('设了 PA_HEAVY_SLOTS 照设的，不看内存', () => {
    expect(heavySlots({ PA_HEAVY_SLOTS: '3' }, 0)).toBe(3);
    expect(heavySlots({ PA_HEAVY_SLOTS: '1' }, 16 * GB)).toBe(1);
  });

  it('PA_HEAVY_SLOTS 不合法时按内存给', () => {
    expect(heavySlots({ PA_HEAVY_SLOTS: 'abc' }, 16 * GB)).toBe(4);
    expect(heavySlots({ PA_HEAVY_SLOTS: '0' }, 1.5 * GB)).toBe(2);
    expect(heavySlots({ PA_HEAVY_SLOTS: 'NaN' }, 5 * GB)).toBe(3);
  });
});
