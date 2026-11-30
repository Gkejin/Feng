import { describe, expect, it } from 'vitest';
import { titleBarColorsOf } from './title-bar';

describe('顶栏颜色', () => {
  it('只收两个十六进制颜色', () => {
    expect(titleBarColorsOf({ color: '#f4f1ea', symbolColor: '#222222' })).toEqual({
      color: '#f4f1ea',
      symbolColor: '#222222',
    });
    expect(titleBarColorsOf({ color: '#00000000', symbolColor: '#fff' })).toBeNull();
    expect(titleBarColorsOf({ color: 'red', symbolColor: '#222222' })).toBeNull();
    expect(titleBarColorsOf(null)).toBeNull();
    expect(titleBarColorsOf(['#000000', '#ffffff'])).toBeNull();
  });
});
