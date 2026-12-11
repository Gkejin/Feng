import { describe, expect, it } from 'vitest';
import {
  butlerPrompt,
  MEMORY_OFF,
  passageMetaText,
  passageSource,
  passagesFrom,
  semanticNote,
} from './KnowledgeAsk';
import { answerFailureText, answerPayload, answerPieces, answerReplyFrom } from './AskAnswer';
import { BUTLER_FILLED } from './session';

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

  it('出处：标题和小标题一样只写一次，两个都空拿文件名兜底，行号小于等于 0 不写', () => {
    const one = (extra: Partial<typeof base>) => passageSource({ ...base, matched: [], ...extra });
    expect(one({ heading: '番茄' })).toBe('番茄 · 第 3–8 行');
    expect(one({ title: '', heading: '' })).toBe('番茄 · 第 3–8 行');
    expect(one({ title: '', heading: '', path: 'D:\\资料\\红果子.md' })).toBe('红果子 · 第 3–8 行');
    expect(one({ title: '', heading: '育苗' })).toBe('育苗 · 第 3–8 行');
    expect(one({ startLine: 0, endLine: 0 })).toBe('番茄 · 育苗');
    expect(one({ startLine: 5, endLine: 5 })).toBe('番茄 · 育苗 · 第 5 行');
  });
});

describe('资料库里的说法', () => {
  it('记忆管理关着时指到左栏的插件中心', () => {
    expect(MEMORY_OFF).toBe(
      '没能存进记忆：「记忆管理」插件关着。到左栏的「插件中心」打开它，再点一次',
    );
  });

  it('交给风回答以后只说填好了，要人自己点发送', () => {
    expect(BUTLER_FILLED).toBe('已填进输入框，核对后点发送');
  });

  it('交给风的那段话不再写管家', () => {
    const text = butlerPrompt(
      '番茄怎么育苗',
      passagesFrom([
        {
          path: 'D:/资料/番茄.md',
          title: '番茄',
          heading: '育苗',
          startLine: 3,
          endLine: 8,
          text: '番茄育苗先催芽',
          score: 0.5,
        },
      ]),
    );
    expect(text).not.toContain('管家');
    expect(text).toContain('【1】');
  });
});

describe('直接回答', () => {
  it('送去的是保留的那几段正文，顺序就是【n】的 n', () => {
    expect(
      answerPayload('番茄怎么育苗', [
        { key: 'a.md:3', text: '甲段' },
        { key: 'c.md:7', text: '丙段' },
      ]),
    ).toEqual({
      op: 'ask',
      question: '番茄怎么育苗',
      passages: [{ text: '甲段' }, { text: '丙段' }],
    });
  });

  it('回答里的【1】【2】拆成能点的引用，超出段数的号原样当字', () => {
    const pieces = answerPieces('先催芽【1】，再保温[2]。另见【9】', 2);
    expect(pieces).toEqual([
      { kind: 'text', value: '先催芽' },
      { kind: 'cite', value: '【1】', index: 1 },
      { kind: 'text', value: '，再保温' },
      { kind: 'cite', value: '【2】', index: 2 },
      { kind: 'text', value: '。另见【9】' },
    ]);
  });

  it('回包按外部数据收：答成要 ok 且有字，坏包当没答成', () => {
    expect(answerReplyFrom({ ok: true, answer: ' 先催芽【1】 ' })).toEqual({
      ok: true,
      answer: '先催芽【1】',
      reason: '',
    });
    expect(answerReplyFrom({ ok: true, answer: '' }).ok).toBe(false);
    expect(answerReplyFrom(null)).toEqual({ ok: false, answer: '', reason: '' });
    expect(answerReplyFrom({ ok: false, reason: '模型没回或超时，先看检索到的原文' }).reason).toBe(
      '模型没回或超时，先看检索到的原文',
    );
  });

  it('没答成说原因和下一步，写明原文还在；没接主力模型指去设置', () => {
    const failed = answerFailureText('模型没回或超时，先看检索到的原文');
    expect(failed).toContain('没能直接回答：模型没回或超时');
    expect(failed).toContain('下面找到的原文还在');
    expect(answerFailureText('')).toContain('模型没给出回答');
    expect(answerFailureText('还没配知识库问答用的主力对话模型')).toContain('「资料库主力模型」');
  });
});
