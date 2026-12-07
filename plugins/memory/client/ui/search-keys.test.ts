import { describe, expect, it } from 'vitest';
import { searchesOnKey } from './search-keys';

describe('记忆页全文搜索框的回车', () => {
  it('回车就搜，输入法选字时的回车不算', () => {
    expect(searchesOnKey('Enter', false)).toBe(true);
    expect(searchesOnKey('Enter', true)).toBe(false);
    expect(searchesOnKey('a', false)).toBe(false);
  });
});
