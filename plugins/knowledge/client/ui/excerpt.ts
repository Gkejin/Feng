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

/** 卡片上最多露几个字：多的用省略号收住，点标题看全文，卡片上不再挂「展开全文」。 */
export const CARD_EXCERPT_CHARS = 120;

/** 一行是不是表格行（去竖线前的原文）。 */
function isTableLine(line: string): boolean {
  const trimmed = line.trim();
  return trimmed.startsWith('|') || (trimmed.includes('|') && trimmed.endsWith('|'));
}

/**
 * 资料卡片上的摘要：只留正文句子，表格整块不上卡片（表头「编号 · 规则 · 判据」这类是内部格式，2026-12-14 走查第 50 条）；
 * 整篇只有表格时才退回用表格里的数据行（不含表头）。超过 CARD_EXCERPT_CHARS 个字用省略号收住。
 */
export function cardExcerpt(text: string, title: string): string {
  const body = text.replace(FRONT_MATTER, '');
  const lines = body.split(/\r?\n/u);
  const prose = lines.filter((line) => !isTableLine(line)).join('\n');
  let plain = plainExcerpt(prose, title);
  if (plain === '') {
    // 只有表格：去掉表头（分隔行上面那一行）和分隔行，留数据行。
    const rows = lines.filter(
      (line, at) =>
        isTableLine(line) && !TABLE_RULE.test(line) && !TABLE_RULE.test(lines[at + 1] ?? ''),
    );
    plain = plainExcerpt(rows.join('\n'), title);
  }
  const flat = plain.replace(/\s*\n+\s*/gu, ' ').trim();
  const chars = [...flat];
  return chars.length <= CARD_EXCERPT_CHARS
    ? flat
    : `${chars.slice(0, CARD_EXCERPT_CHARS).join('')}…`;
}

/**
 * 「全部资料」页签顶上那行：读完了才报篇数，还没读完不写「已读进 0 份」（走查第 49 条）；
 * 正在读由下面列表的位置说（「正在读这个文件夹里的资料…」），这行不重复。
 */
export function notesSummary(input: {
  readonly directory: string;
  readonly scanned: boolean;
  readonly notes: number;
  readonly links: number;
}): string {
  if (input.directory === '' || !input.scanned) return '';
  return `已读进 ${String(input.notes)} 份资料、${String(input.links)} 处链接；目前只读 Markdown 笔记（.md 文件），不会改你的原文件。`;
}
