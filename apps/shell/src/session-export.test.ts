import { describe, expect, it } from 'vitest';
import { exportedMarkdown, exportFileName } from './session-export';

describe('会话导出', () => {
  it('文件名去掉 Windows 不认的字符，太长截短，空了有个默认名', () => {
    expect(exportFileName('清掉 build/ 目录：第 2 次?')).toBe('清掉 build 目录：第 2 次.md');
    expect(exportFileName('  ...  ')).toBe('会话导出.md');
    expect(exportFileName('字'.repeat(80))).toBe(`${'字'.repeat(60)}.md`);
  });

  it('只认请求编号对得上的那份正文', () => {
    const state = {
      type: 'groups/state',
      state: { export: { requestId: 'export-1', title: '标题', markdown: '# 标题\n' } },
    };
    expect(exportedMarkdown(state, 'export-1')).toEqual({ title: '标题', markdown: '# 标题\n' });
    expect(exportedMarkdown(state, 'export-2')).toBeNull();
    expect(exportedMarkdown({ state: {} }, 'export-1')).toBeNull();
    expect(exportedMarkdown(undefined, 'export-1')).toBeNull();
  });
});
