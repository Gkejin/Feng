/**
 * 左栏搜索「消息」结果的纯逻辑（走查 69）：后端的命中（hits）带命中句前后文和命中词位置，
 * 这里把前后文切成「普通 / 命中」几段给界面加粗，再拼出命中在哪（会话标题、第几条、是不是已归档）。
 * 老后端只有 snippet、没有位置时退回按关键词找，大小写不敏感；都找不到就整段原样。
 */
import type { MessageMatch } from '@host';

export interface HitPart {
  readonly text: string;
  readonly hit: boolean;
}

/** 按关键词切：每处出现都标命中，大小写不敏感；关键词空或没出现就整段一个普通段。 */
export function splitByNeedle(text: string, needle: string): readonly HitPart[] {
  const word = needle.trim().toLowerCase();
  if (word === '' || text === '') return text === '' ? [] : [{ text, hit: false }];
  const lower = text.toLowerCase();
  const parts: HitPart[] = [];
  let from = 0;
  let at = lower.indexOf(word, from);
  while (at >= 0) {
    if (at > from) parts.push({ text: text.slice(from, at), hit: false });
    parts.push({ text: text.slice(at, at + word.length), hit: true });
    from = at + word.length;
    at = lower.indexOf(word, from);
  }
  if (from < text.length) parts.push({ text: text.slice(from), hit: false });
  return parts;
}

/**
 * 命中句切段：位置在 snippet 范围里就按后端给的 [matchStart, matchEnd) 切（后端已经算好前后文，
 * 界面不再自己找，词形变了也对得上）；位置缺了、越界了就按关键词找。
 */
export function hitParts(match: MessageMatch, needle: string): readonly HitPart[] {
  const { snippet } = match;
  const start = match.matchStart;
  const end = match.matchEnd;
  if (
    start === undefined ||
    end === undefined ||
    start < 0 ||
    end <= start ||
    end > snippet.length
  ) {
    return splitByNeedle(snippet, needle);
  }
  const parts: HitPart[] = [];
  if (start > 0) parts.push({ text: snippet.slice(0, start), hit: false });
  parts.push({ text: snippet.slice(start, end), hit: true });
  if (end < snippet.length) parts.push({ text: snippet.slice(end), hit: false });
  return parts;
}

/**
 * 命中在哪，一句话：「会话标题 · 第 N 条」，已归档的前面标「已归档」。
 * 标题先用命中自带的（归档了、列表里没有也有名字），没有再按会话编号找；第几条没有就不写。
 */
export function hitWhere(match: MessageMatch, titleOf: (sessionId: string) => string): string {
  const title = match.sessionTitle ?? titleOf(match.sessionId);
  const parts: string[] = [];
  if (match.archived === true) parts.push('已归档');
  if (title !== '') parts.push(title);
  if (match.position !== undefined && match.position > 0) parts.push(`第 ${match.position} 条`);
  return parts.join(' · ');
}
