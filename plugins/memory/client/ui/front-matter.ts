/**
 * 文件开头的信息头（--- 包起来的 name、description 这类）：按排版读时单独拿出来，
 * 不然 Markdown 会把信息头最后那行 --- 当成标题下划线，整段排成一个大标题（技能的 SKILL.md 都带）。
 */
export interface FrontMatterSplit {
  /** 信息头里的原文（不含上下两行 ---）；没有信息头是空串。 */
  readonly head: string;
  /** 去掉信息头后的正文。 */
  readonly body: string;
}

const FRONT_MATTER = /^\uFEFF?---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/u;

export function splitFrontMatter(text: string): FrontMatterSplit {
  const match = FRONT_MATTER.exec(text);
  if (match === null) return { head: '', body: text };
  return { head: match[1] ?? '', body: text.slice(match[0].length) };
}
