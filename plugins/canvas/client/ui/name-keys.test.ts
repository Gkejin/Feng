import { describe, expect, it } from 'vitest';
import { cancelsOnKey } from './name-keys';

describe('新画布起名框的 Esc', () => {
  it('输入法正在拼字时按 Esc 是取消拼字，不能把整个起名框收掉、打的字丢光', () => {
    expect(cancelsOnKey('Escape', true)).toBe(false);
  });

  it('没在拼字时 Esc 收起起名框，别的键不管', () => {
    expect(cancelsOnKey('Escape', false)).toBe(true);
    expect(cancelsOnKey('Enter', false)).toBe(false);
    expect(cancelsOnKey('a', false)).toBe(false);
  });
});
