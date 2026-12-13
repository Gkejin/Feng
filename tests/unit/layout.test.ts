import { describe, expect, it } from 'vitest';
import { effectiveLayoutWidth, layoutForWidth } from '../../apps/ui/src/layout';

describe('三档断点', () => {
  it.each([
    [1440, 'wide'],
    [1280, 'wide'],
    [1279, 'medium'],
    [1024, 'medium'],
    [1023, 'narrow'],
  ])('%ipx 宽落在 %s 档', (width, expected) => {
    expect(layoutForWidth(width)).toBe(expected);
  });

  it('判据是等效布局宽度：窗口宽除文字缩放倍率', () => {
    expect(effectiveLayoutWidth(1200, 1)).toBe(1200);
    expect(effectiveLayoutWidth(1024, 1.5)).toBeCloseTo(682.67, 1);
    expect(layoutForWidth(1024, 1.5)).toBe('narrow');
    expect(layoutForWidth(1280, 1.25)).toBe('medium');
  });

  it('系统 DPI 不进公式，文字倍率只折算一次', () => {
    expect(layoutForWidth(1280, 2)).toBe('narrow');
    expect(effectiveLayoutWidth(1280, 2)).toBe(640);
  });
});
