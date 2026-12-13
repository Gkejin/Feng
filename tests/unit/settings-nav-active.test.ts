// 设置页目录（t2007）：点了哪项先高亮哪项；手动滚动时取顶端过了阅读线的最后一节；目录贴在正文左边。
import { describe, expect, it } from 'vitest';
import { navLeft, pickActive } from '../../apps/ui/src/components/settings/SettingsNav';

const TOPS = [100, 400, 700, 1000];

describe('设置页目录高亮', () => {
  it('点了目录某项、滚动没停稳：高亮就是点的那项', () => {
    expect(pickActive(TOPS, 120, false, 2)).toBe(2);
    expect(pickActive(TOPS, 120, true, 1)).toBe(1);
  });

  it('滚动停稳后按阅读线取：顶端过了线的最后一节', () => {
    expect(pickActive(TOPS, 450, false, null)).toBe(1);
    expect(pickActive(TOPS, 50, false, null)).toBe(0);
  });

  it('标题停在阅读线下一两个像素也算到了，不退回上一节', () => {
    expect(pickActive(TOPS, 697.5, false, null)).toBe(2);
  });

  it('滚到底算最后一节；钉的下标越界就不认', () => {
    expect(pickActive(TOPS, 120, true, null)).toBe(3);
    expect(pickActive(TOPS, 120, false, 9)).toBe(0);
    expect(pickActive([], 120, false, null)).toBe(-1);
  });
});

describe('设置页目录位置', () => {
  it('目录宽 120，右边离正文 32', () => {
    expect(navLeft(712)).toBe(560);
  });

  it('窗口窄时至少离左边 16', () => {
    expect(navLeft(100)).toBe(16);
  });
});
