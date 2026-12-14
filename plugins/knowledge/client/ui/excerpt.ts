/**
 * 资料卡片上的摘要：把 Markdown 记号去掉，只留看得懂的字。
 * 2026-12-14 真机走查：摘要把表格原样露出来（「| 编号 | 规则 |」「|---|」），标题井号也在。
 * 去掉：开头的信息头、和标题重复的一级标题、代码块的 ``` 行、表格分隔行；
 * 表格行去竖线、格子用「 · 」连；标题井号、列表记号、引用记号、加粗斜体、行内代码、链接和图片记号都去掉。
 */

const FRONT_MATTER = /^\uFEFF?---[ \t]*\r?\n[\s\S]*?\r?\n---[ \t]*(?:\r?\n|$)/u;
/** 表格分隔行：只有竖线、横线、冒号和空白，至少一道横线。 */
const TABLE_RULE = /^\s*\|?\s*:?-{1,}:?\s*(?:\|\s*:?-{1,}:?\s*)*\|?\s*$/u;

function plainInline(text: string): string {
  return text
    .replace(/!\[([^\]]*)\]\([^)]*\)/gu, '$1')
    .replace(/\[([^\]]+)\]\([^)]*\)/gu, '$1')
    .replace(
      /\[\[([^\]|]+)(?:\|([^\]]+))?\]\]/gu,
      (_all, target: string, label?: string) => label ?? target,
    )
    .replace(/(\*\*|__)(.+?)\1/gu, '$2')
    .replace(/(^|[^\w*])\*(?!\s)([^*]+?)\*(?!\w)/gu, '$1$2')
    .replace(/`([^`]+)`/gu, '$1')
    .replace(/~~(.+?)~~/gu, '$1');
}

function plainLine(line: string): string {
  const trimmed = line.trim();
  if (trimmed.startsWith('|') || (trimmed.includes('|') && trimmed.endsWith('|'))) {
    const cells = trimmed
      .replace(/^\||\|$/gu, '')
      .split('|')
      .map((cell) => plainInline(cell.trim()))
      .filter((cell) => cell !== '');
    return cells.join(' · ');
  }
  return plainInline(
    trimmed
      .replace(/^#{1,6}[ \t]+/u, '')
      .replace(/[ \t]+#+$/u, '')
      .replace(/^(?:>[ \t]?)+/u, '')
      .replace(/^(?:[-*+][ \t]+\[[ xX]\][ \t]+|[-*+][ \t]+|\d+[.)][ \t]+)/u, ''),
  );
}

/** title：笔记标题；和它一样的那行一级标题去掉，不重复显示。 */
export function plainExcerpt(text: string, title: string): string {
  const lines = text.replace(FRONT_MATTER, '').split(/\r?\n/u);
  const at = lines.findIndex(
    (line) => /^#[ \t]+/u.test(line) && line.replace(/^#[ \t]+|[ \t#]+$/gu, '') === title,
  );
  if (at >= 0) lines.splice(at, 1);
  const out: string[] = [];
  for (const line of lines) {
    if (
      /^\s*(?:```|~~~)/u.test(line) ||
      TABLE_RULE.test(line) ||
      /^\s*(?:-{3,}|\*{3,})\s*$/u.test(line)
    ) {
      continue;
    }
    const plain = plainLine(line);
    // 连着的空行并成一个。
    if (plain === '' && (out.length === 0 || out[out.length - 1] === '')) continue;
    out.push(plain);
  }
  return out.join('\n').trim();
}
