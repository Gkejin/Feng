import { describe, expect, it } from 'vitest';
import { cleanReportText } from './report-text';

describe('正文剥离思考', () => {
  it('多个收尾标记只留最后一段，代码块里的标记不动', () => {
    expect(
      cleanReportText('第一段思考</think:aaa>第二段思考</think:bbb>## 完成报告\n\n结论：完成。'),
    ).toBe('## 完成报告\n\n结论：完成。');
    const code = '示例：\n```html\n<think>示例标记</think>\n```\n正文。';
    expect(cleanReportText(code)).toBe(code);
  });

  it('只有开头标记时整段不算正文', () => {
    expect(cleanReportText('<think>还没写报告')).toBe('');
  });

  it('英文思考紧接报告标题时从标题开始，反引号和代码块里的标题不算', () => {
    expect(cleanReportText("Let's write final.## 交回报告\n\n完成。")).toBe(
      '## 交回报告\n\n完成。',
    );
    const quoted = '前文提到 `## 报告` 这个词。\n\n正文。';
    expect(cleanReportText(quoted)).toBe(quoted);
    const fenced = '思考\n```\n## 报告\n```\n后文。';
    expect(cleanReportText(fenced)).toBe(fenced);
  });
});
