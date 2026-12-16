import { describe, expect, it } from 'vitest';
import { lineDiff } from '@host';
import { lineDiffRows, rowCounts, rowsQuote, textRows, unifiedRows } from './diff-rows';

describe('右栏的行：预览、git 差异、撤回记录对比', () => {
  it('预览按行编号，\\r\\n 也认，末尾换行不多出一行', () => {
    expect(textRows('a\r\nb\n')).toEqual([
      { kind: 'text', text: 'a', oldLine: null, newLine: 1 },
      { kind: 'text', text: 'b', oldLine: null, newLine: 2 },
    ]);
    expect(textRows('')).toEqual([]);
  });

  it('统一格式差异：@@ 定起始行号，加删没变各带对的行号，无换行说明不画', () => {
    const rows = unifiedRows(
      [
        '@@ -3,3 +3,3 @@ fn',
        ' keep',
        '-old',
        '+new',
        '\\ No newline at end of file',
        '@@ -20 +20,2 @@',
        ' x',
        '+y',
      ].join('\n'),
    );
    expect(rows.map((row) => [row.kind, row.oldLine, row.newLine, row.text])).toEqual([
      ['hunk', null, null, '@@ -3,3 +3,3 @@ fn'],
      ['same', 3, 3, 'keep'],
      ['removed', 4, null, 'old'],
      ['added', null, 4, 'new'],
      ['hunk', null, null, '@@ -20 +20,2 @@'],
      ['same', 20, 20, 'x'],
      ['added', null, 21, 'y'],
    ]);
    expect(rowCounts(rows)).toEqual({ added: 2, removed: 1 });
    // 第一个 @@ 之前的头不画。
    expect(unifiedRows('diff --git a/x b/x\n+++ b/x')).toEqual([]);
  });

  it('撤回记录的前后全文按行对比，也带行号', () => {
    const rows = lineDiffRows(lineDiff('a\nb\nc\n', 'a\nB\nc\n'));
    expect(rows.map((row) => [row.kind, row.oldLine, row.newLine])).toEqual([
      ['same', 1, 1],
      ['removed', 2, null],
      ['added', null, 2],
      ['same', 3, 3],
    ]);
  });

  it('选几行写成引用：写明文件和行号，差异行前带 + -，分段行不进', () => {
    const rows = textRows('one\ntwo\nthree');
    expect(rowsQuote('src/a.ts', rows, { anchor: 2, focus: 1 }, false)).toEqual({
      from: 'src/a.ts 第 2–3 行',
      text: 'two\nthree',
    });
    expect(rowsQuote('src/a.ts', rows, { anchor: 0, focus: 0 }, false)?.from).toBe(
      'src/a.ts 第 1 行',
    );
    expect(rowsQuote('src/a.ts', rows, null, false)).toBeNull();
    const diff = unifiedRows('@@ -1,2 +1,2 @@\n-a\n+b\n c');
    expect(rowsQuote('x.md', diff, { anchor: 0, focus: 3 }, true)).toEqual({
      from: 'x.md 第 1–2 行（改动）',
      text: '-a\n+b\n c',
    });
    expect(rowsQuote('x.md', diff, { anchor: 0, focus: 0 }, true)).toBeNull();
  });
});
