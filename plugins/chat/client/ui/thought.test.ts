import { describe, expect, it } from 'vitest';
import { showThought, thinkingMs, thoughtLabel } from './thought';

describe('思考那一行（走查第 65 条）', () => {
  it('几段思考的时长加起来；还在想的那段数到现在', () => {
    const items = [
      { at: 0, updatedAt: 3_000 },
      { at: 10_000, updatedAt: 11_000 },
    ];
    expect(thinkingMs(items, false, 50_000)).toBe(4_000);
    expect(thinkingMs(items, true, 15_000)).toBe(8_000);
  });

  it('还在想只说「思考中…」；想完收成「已思考 N 秒」，秒数四舍五入', () => {
    expect(thoughtLabel(2_000, true)).toBe('思考中…');
    expect(thoughtLabel(2_600, false)).toBe('已思考 3 秒');
    expect(thoughtLabel(65_000, false)).toBe('已思考 1 分 5 秒');
  });

  it('想完不到 1 秒的不占一行，还在想的总要出', () => {
    expect(showThought(900, false)).toBe(false);
    expect(showThought(0, true)).toBe(true);
    expect(showThought(1_000, false)).toBe(true);
  });
});
