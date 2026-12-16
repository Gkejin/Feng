// 设置页目录（t2007）：点了哪项先高亮哪项；手动滚动时取顶端过了阅读线的最后一节；阅读线在吸顶区下沿往下三成可视高度处（走查 58）。
import { describe, expect, it } from 'vitest';
import { pickActive, readingLine } from '../../apps/ui/src/components/settings/SettingsNav';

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

describe('设置页目录的阅读线（走查 58）', () => {
  it('阅读线在吸顶区下沿往下可视高度的三成处', () => {
    expect(readingLine(40, 120, 600)).toBe(40 + 120 + 180);
  });

  it('可视区很矮时至少离吸顶区下沿 16', () => {
    expect(readingLine(0, 100, 20)).toBe(116);
  });

  it('看着「通知」那段、它的标题还在屏幕上半截时，高亮已经是「通知」', () => {
    // 「阅读」标题早滚上去了，「通知」标题在吸顶区下 150 处，正文占了下面大半屏。
    const line = readingLine(0, 100, 700);
    expect(pickActive([-400, 250], line, false, null)).toBe(1);
  });
});
