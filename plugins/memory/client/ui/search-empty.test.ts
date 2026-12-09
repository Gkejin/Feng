import { describe, expect, it } from 'vitest';
import { MAX_SEARCH_RESULTS, SEARCH_SCOPE_TEXT, searchSummaryOf } from './search-empty';

describe('记忆页全文搜索的空态和尾行', () => {
  it('还没搜过时什么都不出', () => {
    expect(searchSummaryOf(null, 0)).toEqual({ empty: null, capped: null });
  });

  it('0 条时出空态，带上搜的词', () => {
    expect(searchSummaryOf(' 周报 ', 0)).toEqual({
      empty: '没找到含「周报」的项目文件，换个词再搜',
      capped: null,
    });
    expect(SEARCH_SCOPE_TEXT).toContain('超过 2 MB');
  });

  it('正好到上限时出尾行，差一条不出', () => {
    expect(searchSummaryOf('周报', MAX_SEARCH_RESULTS).capped).toBe(
      '只列前 200 条，换个更准的词能找得更全',
    );
    expect(searchSummaryOf('周报', MAX_SEARCH_RESULTS - 1)).toEqual({ empty: null, capped: null });
  });
});
