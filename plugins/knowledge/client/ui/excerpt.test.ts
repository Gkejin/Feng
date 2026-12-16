import { describe, expect, it } from 'vitest';
import { CARD_EXCERPT_CHARS, cardExcerpt, plainExcerpt } from './excerpt';

describe('资料卡片摘要去掉 Markdown 记号', () => {
  it('表格去竖线、分隔行不要，格子用「 · 」连', () => {
    const text = '# 派活规矩\n\n| 编号 | 规则 |\n|---|:---:|\n| 1 | **删东西**进回收站 |\n';
    expect(plainExcerpt(text, '派活规矩')).toBe('编号 · 规则\n1 · 删东西进回收站');
  });

  it('标题井号、列表、引用、链接、行内代码都去掉', () => {
    const text =
      '## 小节\n- 第一条 [看这里](https://example.com)\n1. 跑 `npm test`\n> 引一句\n- [x] 做完了';
    expect(plainExcerpt(text, '别的')).toBe('小节\n第一条 看这里\n跑 npm test\n引一句\n做完了');
  });

  it('信息头、代码块围栏、分隔线不要，连着的空行并成一个', () => {
    const text = '---\nname: a\n---\n正文\n\n\n```js\nlet a = 1;\n```\n---\n收尾 [[链接|别名]]';
    expect(plainExcerpt(text, 't')).toBe('正文\n\nlet a = 1;\n收尾 别名');
  });

  it('普通段落原样留着，带竖线的句子不当表格', () => {
    expect(plainExcerpt('a | b 只是句话', 't')).toBe('a | b 只是句话');
  });
});

describe('卡片上的摘要（走查第 50 条：正文不露内部格式）', () => {
  it('表格不进摘要，正文压成一行、去掉 markdown 记号', () => {
    const text = [
      '# 判据清单',
      '',
      '| 编号 | 规则 | 判据 |',
      '| --- | --- | --- |',
      '| R1 | 不写死颜色 | 只用令牌 |',
      '',
      '先看**这一段**说明。',
      '- 第二点',
    ].join('\n');
    const excerpt = cardExcerpt(text, '判据清单');
    expect(excerpt).not.toContain('|');
    expect(excerpt).not.toContain('编号 · 规则');
    expect(excerpt).not.toContain('**');
    expect(excerpt).not.toContain('\n');
    expect(excerpt).toContain('这一段');
  });

  it('整篇只有表格：用数据行，不用表头', () => {
    const text = ['| 编号 | 规则 |', '| --- | --- |', '| R1 | 不写死颜色 |'].join('\n');
    const excerpt = cardExcerpt(text, '');
    expect(excerpt).toContain('不写死颜色');
    expect(excerpt).not.toContain('编号');
  });

  it('太长用省略号收住', () => {
    const excerpt = cardExcerpt('字'.repeat(500), '');
    expect([...excerpt]).toHaveLength(CARD_EXCERPT_CHARS + 1);
    expect(excerpt.endsWith('…')).toBe(true);
  });
});
