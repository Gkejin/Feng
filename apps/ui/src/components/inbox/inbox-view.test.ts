import { describe, expect, it } from 'vitest';
import { jumpsOnKey } from './inbox-view';

describe('通知浮层', () => {
  it('条目自己有焦点时回车、空格才跳过去；焦点在里面的「看过了」上不跳', () => {
    expect(jumpsOnKey('Enter', true)).toBe(true);
    expect(jumpsOnKey(' ', true)).toBe(true);
    expect(jumpsOnKey('Enter', false)).toBe(false);
    expect(jumpsOnKey(' ', false)).toBe(false);
    expect(jumpsOnKey('a', true)).toBe(false);
  });
});
