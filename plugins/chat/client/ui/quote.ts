/**
 * 回答里划选的一段挂进输入框：「添加到会话」记成「摘自 某成员：」，「回复」记成「回复 某成员：」，
 * 下面每行前加「> 」引用原文，几段之间空一行，正文接在最后。成员收到的就是这样一段字，看得懂引的是谁的哪段。
 * 草稿也按这个样子存：切走再切回来、重启以后，引用块从草稿里拆出来照旧画在框上面。
 */

export type QuoteKind = 'add' | 'reply';

export interface Quote {
  readonly kind: QuoteKind;
  /** 原话是谁说的：成员名，或「会话「标题」」。 */
  readonly from: string;
  readonly text: string;
}

const HEAD = /^(摘自|回复) (.+)：$/u;
const KIND_WORD: Readonly<Record<QuoteKind, string>> = { add: '摘自', reply: '回复' };

/** 一段引用写成的字：头一行写摘自谁或回复谁，下面每行前加「> 」，空行写成单个「>」。 */
export function quoteBlock(quote: Quote): string {
  const from = quote.from.trim() === '' ? '回答' : quote.from.trim();
  const lines = quote.text
    .replace(/\s+$/u, '')
    .split(/\r?\n/u)
    .map((line) => (line === '' ? '>' : `> ${line}`));
  return [`${KIND_WORD[quote.kind]} ${from}：`, ...lines].join('\n');
}

/** 引用块在前、正文在后，中间空一行；没有引用时正文原样回去。 */
export function withQuotes(body: string, quotes: readonly Quote[]): string {
  if (quotes.length === 0) return body;
  const blocks = quotes.filter((quote) => quote.text.trim() !== '').map(quoteBlock);
  if (blocks.length === 0) return body;
  return body === '' ? blocks.join('\n\n') : `${blocks.join('\n\n')}\n\n${body}`;
}

/** 从一句话开头拆出引用块；开头不是引用块时原样回去，正文里间着的「> 」不动。 */
export function splitQuotes(text: string): {
  readonly quotes: readonly Quote[];
  readonly body: string;
} {
  const lines = text.split(/\r?\n/u);
  const quotes: Quote[] = [];
  let at = 0;
  while (at < lines.length) {
    const head = HEAD.exec(lines[at] ?? '');
    if (head === null || !(lines[at + 1] ?? '').startsWith('>')) break;
    let end = at + 1;
    const quoted: string[] = [];
    while (end < lines.length && (lines[end] ?? '').startsWith('>')) {
      quoted.push((lines[end] ?? '').replace(/^> ?/u, ''));
      end += 1;
    }
    quotes.push({
      kind: head[1] === '回复' ? 'reply' : 'add',
      from: head[2] ?? '',
      text: quoted.join('\n'),
    });
    at = end;
    // 块和块、块和正文之间那一行空行
    if (at < lines.length && lines[at] === '') at += 1;
  }
  if (quotes.length === 0) return { quotes, body: text };
  return { quotes, body: lines.slice(at).join('\n') };
}

/** 引用块上露出来的那一截：收成一行，太长的截断加省略号。 */
export function quoteExcerpt(text: string, limit = 80): string {
  const flat = text.replace(/\s+/gu, ' ').trim();
  const chars = Array.from(flat);
  return chars.length > limit ? `${chars.slice(0, limit).join('')}…` : flat;
}
