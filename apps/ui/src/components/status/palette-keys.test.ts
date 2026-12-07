import { describe, expect, it } from 'vitest';
import { paletteKey } from './palette-keys';

describe('命令面板搜索框的按键', () => {
  it('输入法正在拼字时回车和上下键都交给输入法，不执行命令、不换选中项', () => {
    expect(paletteKey('Enter', true)).toBeNull();
    expect(paletteKey('ArrowDown', true)).toBeNull();
    expect(paletteKey('ArrowUp', true)).toBeNull();
  });

  it('没在拼字：上下键换选中项，回车执行，Tab 不出框', () => {
    expect(paletteKey('ArrowDown', false)).toBe('down');
    expect(paletteKey('ArrowUp', false)).toBe('up');
    expect(paletteKey('Enter', false)).toBe('run');
    expect(paletteKey('Tab', false)).toBe('stay');
    expect(paletteKey('a', false)).toBeNull();
  });
});
