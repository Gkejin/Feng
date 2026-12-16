import { describe, expect, it } from 'vitest';
import { quoteBlock, quoteExcerpt, splitQuotes, withQuotes, type Quote } from './quote';
import { pendingQuotes, quoteBus, requestQuote, resetQuoteBus, takeQuotes } from './quote-bus';

describe('划选一段挂进输入框（走查第 87、88 条）', () => {
  const add: Quote = { kind: 'add', from: 'Codex', text: '第一行\n\n第三行' };
  const reply: Quote = { kind: 'reply', from: 'Claude Code', text: '这段要改' };

  it('「添加到会话」写成「摘自 成员：」加逐行引用，空行写成单个「>」', () => {
    expect(quoteBlock(add)).toBe('摘自 Codex：\n> 第一行\n>\n> 第三行');
  });

  it('引用块在前、正文在后，拆回来原样', () => {
    const text = withQuotes('我的看法', [add, reply]);
    expect(text).toBe(
      '摘自 Codex：\n> 第一行\n>\n> 第三行\n\n回复 Claude Code：\n> 这段要改\n\n我的看法',
    );
    expect(splitQuotes(text)).toEqual({ quotes: [add, reply], body: '我的看法' });
  });

  it('只有引用没写字也拆得回来；没有引用时正文原样', () => {
    expect(splitQuotes(withQuotes('', [reply]))).toEqual({ quotes: [reply], body: '' });
    expect(withQuotes('就一句', [])).toBe('就一句');
    expect(splitQuotes('就一句')).toEqual({ quotes: [], body: '就一句' });
  });

  it('正文自己写的「> 」不当引用拆', () => {
    const text = '先说一句\n> 这是我自己写的';
    expect(splitQuotes(text)).toEqual({ quotes: [], body: text });
  });

  it('正文开头的空行在来回拆拼里不丢', () => {
    const text = withQuotes('\n第二行开始', [add]);
    expect(splitQuotes(text).body).toBe('\n第二行开始');
  });

  it('引用块上露的一截收成一行，太长截断', () => {
    expect(quoteExcerpt('a\nb   c')).toBe('a b c');
    expect(quoteExcerpt('一二三四五', 3)).toBe('一二三…');
  });

  it('时间线送来的引用按对话收，收走就清掉', () => {
    resetQuoteBus();
    requestQuote('s-1', reply);
    requestQuote('s-1', add);
    requestQuote('s-2', add);
    requestQuote('s-1', { kind: 'add', from: 'x', text: '   ' });
    expect(pendingQuotes(quoteBus.getState(), 's-1')).toEqual([reply, add]);
    expect(takeQuotes('s-1')).toEqual([reply, add]);
    expect(pendingQuotes(quoteBus.getState(), 's-1')).toEqual([]);
    expect(takeQuotes('s-1')).toEqual([]);
    expect(pendingQuotes(quoteBus.getState(), 's-2')).toEqual([add]);
    resetQuoteBus();
    expect(pendingQuotes(quoteBus.getState(), 's-2')).toEqual([]);
  });
});
