import { describe, expect, it } from 'vitest';
import { contextHint } from './context-hint';

describe('上下文快满的提醒', () => {
  it('没到八成不说', () => {
    expect(contextHint(640, 8192)).toBeNull();
    expect(contextHint(6553, 8192)).toBeNull();
  });

  it('到八成说一句人话，带百分比，不报原始数字', () => {
    const text = contextHint(6600, 8192);
    expect(text).toContain('已用 81%');
    expect(text).toContain('开个新对话');
    expect(text).not.toContain('8192');
  });

  it('超过总量按 100% 说', () => {
    expect(contextHint(9000, 8192)).toContain('已用 100%');
  });

  it('总量没有或数不对时不说', () => {
    expect(contextHint(100, 0)).toBeNull();
    expect(contextHint(Number.NaN, 8192)).toBeNull();
    expect(contextHint(-1, 8192)).toBeNull();
  });
});
