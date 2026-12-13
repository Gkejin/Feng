/** 聊天长文折叠：超过 8 行，或单行超过 2000 字，都先收起。 */
import { describe, expect, it } from 'vitest';
import { shouldFold } from './Entries';

describe('长文折叠', () => {
  it('9 行折叠，8 行不折叠', () => {
    expect(
      shouldFold(Array.from({ length: 9 }, (_, index) => `第 ${index + 1} 行`).join('\n')),
    ).toBe(true);
    expect(shouldFold(Array.from({ length: 8 }, () => '一行').join('\n'))).toBe(false);
  });

  it('单行 2001 字折叠，2000 字不折叠', () => {
    expect(shouldFold('字'.repeat(2001))).toBe(true);
    expect(shouldFold('字'.repeat(2000))).toBe(false);
  });

  it('短文不折叠', () => {
    expect(shouldFold('好的，我这就去改')).toBe(false);
  });
});
