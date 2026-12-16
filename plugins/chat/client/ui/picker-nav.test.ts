import { describe, expect, it } from 'vitest';
import { firstPickable, navKey, settleActive, stepRow } from './picker-nav';

const rows = [{ off: true }, {}, { off: true }, {}];

describe('斜杠菜单和 @ 菜单共用的键位（走查第 96 条）', () => {
  it('上下键跳过挑不了的行，走到头绕回来', () => {
    expect(firstPickable(rows)).toBe(1);
    expect(stepRow(rows, 1, 1)).toBe(3);
    expect(stepRow(rows, 3, 1)).toBe(1);
    expect(stepRow(rows, 1, -1)).toBe(3);
    expect(stepRow([{ off: true }], 0, 1)).toBe(-1);
  });

  it('挑中的行变得挑不了时落到头一个能挑的', () => {
    expect(settleActive(rows, 0)).toBe(1);
    expect(settleActive(rows, 3)).toBe(3);
    expect(settleActive(rows, 9)).toBe(1);
  });

  it('左右换类，只有一类时左右键归输入框', () => {
    const state = { rows, active: 1, tabCount: 3, tab: 0 };
    expect(navKey('ArrowRight', state, {})).toEqual({ kind: 'tab', tab: 1 });
    expect(navKey('ArrowLeft', state, {})).toEqual({ kind: 'tab', tab: 2 });
    expect(navKey('ArrowLeft', { ...state, tabCount: 1 }, {})).toBeNull();
  });

  it('回车、Tab 放进框里；Shift、Ctrl 加回车不拦；一行都挑不了时回车照常发', () => {
    const state = { rows, active: 1, tabCount: 1, tab: 0 };
    expect(navKey('Enter', state, {})).toEqual({ kind: 'pick', active: 1 });
    expect(navKey('Tab', state, {})).toEqual({ kind: 'pick', active: 1 });
    expect(navKey('Enter', state, { ctrl: true })).toBeNull();
    expect(navKey('Enter', state, { shift: true })).toBeNull();
    expect(navKey('Enter', { ...state, rows: [{ off: true }] }, {})).toBeNull();
    expect(navKey('ArrowDown', state, {})).toEqual({ kind: 'move', active: 3 });
  });

  it('Esc 关掉；输入法选字时一律不管', () => {
    const state = { rows, active: 1, tabCount: 2, tab: 0 };
    expect(navKey('Escape', state, {})).toEqual({ kind: 'close' });
    expect(navKey('Enter', state, { composing: true })).toBeNull();
  });
});
