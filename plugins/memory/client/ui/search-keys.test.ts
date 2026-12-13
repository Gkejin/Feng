import { describe, expect, it } from 'vitest';
import { searchAllowed, searchesOnKey } from './search-keys';

describe('记忆页全文搜索框的回车', () => {
  it('回车就搜，输入法选字时的回车不算', () => {
    expect(searchesOnKey('Enter', false)).toBe(true);
    expect(searchesOnKey('Enter', true)).toBe(false);
    expect(searchesOnKey('a', false)).toBe(false);
  });
});

describe('记忆页全文搜索进行中', () => {
  it('正在搜（或页上别的事在忙）时不再发一次；没写字也不发', () => {
    expect(searchAllowed('风', '')).toBe(true);
    expect(searchAllowed('风', '正在搜索…')).toBe(false);
    expect(searchAllowed('  ', '')).toBe(false);
  });
});
