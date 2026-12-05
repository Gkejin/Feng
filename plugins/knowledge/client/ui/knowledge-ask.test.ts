import { describe, expect, it } from 'vitest';
import { semanticNote } from './KnowledgeAsk';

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
