/**
 * 右栏预览和审阅共用的「一行一行」：代码预览、git 统一格式差异、撤回记录前后全文的按行对比，都换成同一种行，
 * 由 LineView 画（左边行号，差异行红绿底）。这里还管选中几行后怎么写成引用（文件、行号、原文）。
 */
import type { DiffLine } from '@host';

export type LineKind = 'text' | 'same' | 'added' | 'removed' | 'hunk';

export interface LineRow {
  readonly kind: LineKind;
  readonly text: string;
  /** 改之前第几行（差异里的删去、没变的行有）。 */
  readonly oldLine: number | null;
  /** 改之后第几行；代码预览就是第几行。 */
  readonly newLine: number | null;
}

/** 拆成行：\r\n 和 \n 都认；末尾那个换行不算多出一行空行。 */
export function splitLines(text: string): string[] {
  if (text === '') return [];
  const lines = text.split(/\r?\n/u);
  if (lines[lines.length - 1] === '') lines.pop();
  return lines;
}

/** 代码预览：每行带行号。 */
export function textRows(text: string): LineRow[] {
  return splitLines(text).map((line, index) => ({
    kind: 'text',
    text: line,
    oldLine: null,
    newLine: index + 1,
  }));
}

const HUNK = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@(.*)$/u;

/**
 * git 统一格式的差异（从第一个 @@ 起）换成行：@@ 那行当分段标记，后面逐行带新旧行号。
 * 「\ No newline at end of file」这种说明行不画；认不出的行按没变的照写，不丢。
 */
export function unifiedRows(diff: string): LineRow[] {
  const out: LineRow[] = [];
  let oldLine = 0;
  let newLine = 0;
  let inHunk = false;
  for (const line of splitLines(diff)) {
    const hunk = HUNK.exec(line);
    if (hunk !== null) {
      oldLine = Number(hunk[1]);
      newLine = Number(hunk[2]);
      inHunk = true;
      out.push({ kind: 'hunk', text: line, oldLine: null, newLine: null });
      continue;
    }
    if (!inHunk || line.startsWith('\\')) continue;
    const mark = line.charAt(0);
    const body = line.slice(1);
    if (mark === '+') {
      out.push({ kind: 'added', text: body, oldLine: null, newLine });
      newLine += 1;
    } else if (mark === '-') {
      out.push({ kind: 'removed', text: body, oldLine, newLine: null });
      oldLine += 1;
    } else {
      out.push({ kind: 'same', text: mark === ' ' ? body : line, oldLine, newLine });
      oldLine += 1;
      newLine += 1;
    }
  }
  return out;
}

/** 撤回记录前后全文的按行对比（@host 的 lineDiff）换成带行号的行。 */
export function lineDiffRows(lines: readonly DiffLine[]): LineRow[] {
  let oldLine = 1;
  let newLine = 1;
  return lines.map((line) => {
    if (line.kind === 'added')
      return { kind: 'added', text: line.text, oldLine: null, newLine: newLine++ };
    if (line.kind === 'removed')
      return { kind: 'removed', text: line.text, oldLine: oldLine++, newLine: null };
    return { kind: 'same', text: line.text, oldLine: oldLine++, newLine: newLine++ };
  });
}

/** 差异里加了几行、删了几行。 */
export function rowCounts(rows: readonly LineRow[]): { added: number; removed: number } {
  let added = 0;
  let removed = 0;
  for (const row of rows) {
    if (row.kind === 'added') added += 1;
    else if (row.kind === 'removed') removed += 1;
  }
  return { added, removed };
}

/** 选中的那几行：按画出来的顺序，起止都含。 */
export interface LineSelection {
  readonly anchor: number;
  readonly focus: number;
}

export function selectionRange(selection: LineSelection | null): [number, number] | null {
  if (selection === null) return null;
  return selection.anchor <= selection.focus
    ? [selection.anchor, selection.focus]
    : [selection.focus, selection.anchor];
}

/** 一行的行号：差异里删去的行用旧行号，其余用新行号；@@ 分段行没有。 */
export function lineNumberOf(row: LineRow): number | null {
  return row.newLine ?? row.oldLine;
}

/**
 * 选中几行写成引用：from 是「文件 第 a–b 行」（一行时「第 a 行」），差异里再标「改动」；
 * 正文是这几行原文，差异行前面带 + / -，@@ 分段行不进引用。选中的全是分段行时回 null。
 */
export function rowsQuote(
  path: string,
  rows: readonly LineRow[],
  selection: LineSelection | null,
  diff: boolean,
): { from: string; text: string } | null {
  const range = selectionRange(selection);
  if (range === null) return null;
  const picked = rows.slice(range[0], range[1] + 1).filter((row) => row.kind !== 'hunk');
  if (picked.length === 0) return null;
  const numbers = picked.map(lineNumberOf).filter((value): value is number => value !== null);
  const first = numbers.length > 0 ? Math.min(...numbers) : null;
  const last = numbers.length > 0 ? Math.max(...numbers) : null;
  const where =
    first === null
      ? ''
      : first === last
        ? ` 第 ${String(first)} 行`
        : ` 第 ${String(first)}–${String(last)} 行`;
  const text = picked
    .map((row) =>
      !diff
        ? row.text
        : row.kind === 'added'
          ? `+${row.text}`
          : row.kind === 'removed'
            ? `-${row.text}`
            : ` ${row.text}`,
    )
    .join('\n');
  return { from: `${path}${where}${diff ? '（改动）' : ''}`, text };
}

/** 大差异、长文件一次最多画多少行；再多给「再显示 N 行」。 */
export const LINE_VIEW_PAGE = 2000;
