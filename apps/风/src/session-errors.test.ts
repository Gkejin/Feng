// 会话报错归类：几种常见原文各归到哪一类，修过的类标出修法，认不出的归「其他」。
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { classifyError, errorsForPaths, formatErrorReport, OTHER_KIND } from './session-errors.ts';

const cleanups: (() => void)[] = [];
afterEach(() => {
  while (cleanups.length > 0) cleanups.pop()?.();
});

describe('报错归类', () => {
  it('几种常见原文各归一类', () => {
    expect(classifyError('Validation failed for tool "run_code": - code: missing')).toBe(
      'run_code 只给了 command',
    );
    expect(
      classifyError(
        "程序未正常结束：程序超出内存上限：ENOENT: no such file, access 'D:\\workspace\\Memory\\a.md'",
      ),
    ).toBe('误报超内存');
    expect(classifyError('程序超出内存上限：InternalError: out of memory')).toBe(OTHER_KIND);
    expect(classifyError("程序未正常结束：'PIPESTATUS' is not defined")).toBe(
      'shell 变量写进了模板字符串',
    );
    expect(classifyError("'process' is not defined")).toBe('当成 Node 去用');
    expect(classifyError("'setTimeout' is not defined")).toBe('setTimeout、console 没定义');
    expect(classifyError("'w' is not defined")).toBe('程序里用了没定义的名字');
    expect(classifyError('Could not find edits[1] in a.ts')).toBe('改文件对不上原文');
    expect(classifyError('完全没见过的报错')).toBe(OTHER_KIND);
  });

  it('从会话文件数报错：只数报错的工具结果，按条数排，修过的类带修法', () => {
    const dir = mkdtempSync(join(tmpdir(), 'feng-errors-'));
    cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
    const line = (message: Record<string, unknown>) => JSON.stringify(message);
    writeFileSync(
      join(dir, 'aaaaaaaa-1.jsonl'),
      [
        line({ role: 'system', content: '规矩' }),
        line({
          role: 'toolResult',
          toolName: 'run_code',
          isError: true,
          content: [{ type: 'text', text: "'PIPESTATUS' is not defined" }],
        }),
        line({
          role: 'toolResult',
          toolName: 'run_code',
          isError: true,
          content: [{ type: 'text', text: "'HOME' is not defined" }],
        }),
        line({
          role: 'toolResult',
          toolName: 'read',
          isError: false,
          content: [{ type: 'text', text: "'PIPESTATUS' is not defined" }],
        }),
        line({
          role: 'toolResult',
          toolName: 'run_code',
          isError: true,
          content: [{ type: 'text', text: '没见过' }],
        }),
        '{"role":"toolResult","isErr', // 被掐断的半行丢掉
      ].join('\n'),
    );

    const report = errorsForPaths([dir]);
    expect(report.sessions).toBe(1);
    expect(report.total).toBe(3);
    expect(report.kinds.map((item) => [item.kind, item.count])).toEqual([
      ['shell 变量写进了模板字符串', 2],
      [OTHER_KIND, 1],
    ]);
    expect(report.kinds[0]?.fixed).toContain('2026-11-28');
    expect(report.kinds[0]?.samples[0]).toContain('aaaaaaaa run_code');
    expect(formatErrorReport(report)).toContain('报错的工具结果 3 条');
  });
});
