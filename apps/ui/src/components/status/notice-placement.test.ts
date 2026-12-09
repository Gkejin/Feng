import { describe, expect, it } from 'vitest';
import { noticePlacement } from './notice-placement';

const center = { left: 232, top: 0, width: 936, height: 900 };
const composer = { left: 233, top: 814, width: 934, height: 86 };

describe('提示条栈放哪', () => {
  it('贴在输入框区上沿再往上 8，横向跟着中栏', () => {
    // 1440×900：输入框区上沿 814，栈底边离窗底 900 - 814 + 8 = 94。
    expect(noticePlacement(composer, center, 900, true)).toEqual({
      left: 232,
      width: 936,
      bottom: 94,
    });
  });

  it('输入框区长高了，栈跟着往上挪', () => {
    const taller = { ...composer, top: 700, height: 200 };
    expect(noticePlacement(taller, center, 900, true)?.bottom).toBe(208);
  });

  it('没有输入框区、被整页盖住或量不到时退回默认位置', () => {
    expect(noticePlacement(null, center, 900, true)).toBeNull();
    expect(noticePlacement(composer, null, 900, true)).toBeNull();
    expect(noticePlacement(composer, center, 900, false)).toBeNull();
    expect(noticePlacement({ ...composer, width: 0, height: 0 }, center, 900, true)).toBeNull();
  });
});
