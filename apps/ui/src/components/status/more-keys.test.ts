import { describe, expect, it } from 'vitest';
import { moreClosesOnKey } from './more-keys';

describe('状态栏「更多」按 Esc', () => {
  it('没有别的浮层开着时，Esc 收起「更多」', () => {
    expect(moreClosesOnKey('Escape', false)).toBe(true);
  });

  it('「用量」这类浮层开着时，Esc 只收那一层，「更多」不跟着收', () => {
    expect(moreClosesOnKey('Escape', true)).toBe(false);
  });

  it('别的键不管', () => {
    expect(moreClosesOnKey('Enter', false)).toBe(false);
  });
});
