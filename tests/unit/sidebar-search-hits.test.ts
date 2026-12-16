/**
 * 左栏搜索「消息」结果（走查 69）：按后端给的命中位置高亮，位置缺了或越界退回按关键词找；
 * 命中在哪写会话标题、第几条，已归档的标出来。
 */
import { describe, expect, it } from 'vitest';
import type { MessageMatch } from '../../apps/ui/src/host/contracts/workspace';
import { hitParts, hitWhere, splitByNeedle } from '../../plugins/groups/client/ui/search-hits';

function match(extra: Partial<MessageMatch>): MessageMatch {
  return { sessionId: 's', messageId: 'm', snippet: '…把周报发给老王，周报要附表…', ...extra };
}

describe('命中句切段', () => {
  it('按后端的 [matchStart, matchEnd) 切，只标那一处', () => {
    const parts = hitParts(match({ matchStart: 2, matchEnd: 4 }), '周报');
    expect(parts).toEqual([
      { text: '…把', hit: false },
      { text: '周报', hit: true },
      { text: '发给老王，周报要附表…', hit: false },
    ]);
  });

  it('命中在开头或结尾也不多出空段', () => {
    expect(hitParts(match({ snippet: '周报', matchStart: 0, matchEnd: 2 }), '')).toEqual([
      { text: '周报', hit: true },
    ]);
  });

  it('没有位置时按关键词找，每处都标，大小写不敏感', () => {
    expect(hitParts(match({}), '周报').filter((part) => part.hit)).toHaveLength(2);
    expect(splitByNeedle('Hello hello', 'HELLO')).toEqual([
      { text: 'Hello', hit: true },
      { text: ' ', hit: false },
      { text: 'hello', hit: true },
    ]);
  });

  it('位置越界或倒过来时不信它，退回按关键词找', () => {
    const snippet = match({}).snippet;
    expect(hitParts(match({ matchStart: 3, matchEnd: 999 }), '老王')).toEqual(
      splitByNeedle(snippet, '老王'),
    );
    expect(hitParts(match({ matchStart: 5, matchEnd: 5 }), '老王')).toEqual(
      splitByNeedle(snippet, '老王'),
    );
  });

  it('关键词没出现就整段一个普通段；空句子没有段', () => {
    expect(splitByNeedle('没有', '周报')).toEqual([{ text: '没有', hit: false }]);
    expect(splitByNeedle('', '周报')).toEqual([]);
  });
});

describe('命中在哪', () => {
  const titleOf = (id: string) => (id === 's' ? '列表里的标题' : '');

  it('标题用命中自带的，再写第几条', () => {
    expect(hitWhere(match({ sessionTitle: '周报', position: 12 }), titleOf)).toBe(
      '周报 · 第 12 条',
    );
  });

  it('命中没带标题按会话编号找；已归档的前面标出来', () => {
    expect(hitWhere(match({ archived: true, position: 3 }), titleOf)).toBe(
      '已归档 · 列表里的标题 · 第 3 条',
    );
  });

  it('找不到标题、没有第几条就只写有的', () => {
    expect(hitWhere(match({ sessionId: 'x' }), titleOf)).toBe('');
    expect(hitWhere(match({ position: 0 }), titleOf)).toBe('列表里的标题');
  });
});
