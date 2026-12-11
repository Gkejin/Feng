import { describe, expect, it } from 'vitest';
import { passageMetaText, passageSource, passagesFrom, semanticNote } from './KnowledgeAsk';

describe('问答里那句「这次按意思找用没用上」', () => {
  it('没接、整理完、正在整理、出错各说一句人话', () => {
    const none = semanticNote(null);
    const off = semanticNote({ state: 'off' });
    const ready = semanticNote({ state: 'ready', total: 120 });
    const indexing = semanticNote({ state: 'indexing', done: 30, total: 120 });
    const failed = semanticNote({ state: 'failed', reason: '密钥不对' });

    // 没接时指到设置里那个选项的真名，用户照着能找到。
    expect(none).toContain('只按字面找');
    expect(none).toContain('资料库按意思找用的模型');
    expect(off).toContain('模型服务');
    expect(off).toContain('资料库按意思找用的模型');

    expect(ready).toContain('120 段');
    expect(ready).toContain('整理好了');

    expect(indexing).toContain('30/120');

    expect(failed.startsWith('没能按意思找：')).toBe(true);
    expect(failed).toContain('这次先按字面找了');
    expect(failed).toContain('密钥不对');

    // 内部叫法（嵌入模型、算好了）不露给用户；对外只有名字，没有过程。
    for (const note of [none, off, ready, indexing, failed]) {
      expect(note).not.toContain('嵌入模型');
      expect(note).not.toContain('算好了');
    }
  });
});

describe('回包段落按外部数据收', () => {
  const base = {
    path: 'D:/资料/番茄.md',
    title: '番茄',
    heading: '育苗',
    startLine: 3,
    endLine: 8,
    text: '番茄育苗先催芽',
    score: 0.5,
  };

  it('matched 缺了或是 null：这段照常画，灰字写按意思找到的，出处和正文都在', () => {
    const passages = passagesFrom([base, { ...base, startLine: 10, endLine: 12, matched: null }]);
    expect(passages).toHaveLength(2);
    for (const passage of passages) {
      expect(passage.matched).toEqual([]);
      expect(passageMetaText(passage)).toBe('按意思找到的');
      expect(passage.text).toBe('番茄育苗先催芽');
    }
    expect(passageSource(passages[0]!)).toBe('番茄 · 育苗 · 第 3–8 行');
  });

  it('带关键词的照旧写包含关键词；不是对象的那段丢掉，别的段不受影响', () => {
    const passages = passagesFrom([null, 'x', { ...base, matched: ['番茄', 1, '育苗'] }]);
    expect(passages).toHaveLength(1);
    expect(passageMetaText(passages[0]!)).toBe('包含关键词：番茄、育苗');
    expect(passagesFrom(undefined)).toEqual([]);
  });
});
