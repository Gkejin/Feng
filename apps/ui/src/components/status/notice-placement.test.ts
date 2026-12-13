import { describe, expect, it } from 'vitest';
import { noticePlacement, spanBesideDrawers } from './notice-placement';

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

describe('抽屉开着时让开（t2100）', () => {
  it('窄档开右栏抽屉：右边收到抽屉左边缘，不伸进抽屉', () => {
    // 600 宽：栈退到整窗 0–600，右栏抽屉 320 宽从 280 起。
    const right = { left: 280, top: 40, width: 320, height: 732 };
    expect(spanBesideDrawers(0, 600, { left: null, right })).toEqual({ left: 0, width: 280 });
  });

  it('窄档开左栏抽屉：左边收到抽屉右边缘，宽度跟着减，右边不动', () => {
    // 900 宽：输入框框子 24–876，左栏抽屉 0–320。
    const left = { left: 0, top: 40, width: 320, height: 732 };
    expect(spanBesideDrawers(24, 852, { left, right: null })).toEqual({ left: 320, width: 556 });
    // 抽屉在栈左边以外：原样不动
    expect(spanBesideDrawers(400, 300, { left, right: null })).toEqual({ left: 400, width: 300 });
    // 都没开：原样
    expect(spanBesideDrawers(24, 852, { left: null, right: null })).toEqual({
      left: 24,
      width: 852,
    });
  });
});
