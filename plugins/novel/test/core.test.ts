import { describe, expect, it } from 'vitest';
import { calibrateRatio, countWords, makeEstimator, rawTokenEstimate } from '../src/core/tokens.ts';
import { clip, firstSentence, locate, splitSentences, tailByParagraph } from '../src/core/text.ts';
import { extractJson, stripThink } from '../src/core/json.ts';
import {
  chapterOrderOf,
  factVisibleAt,
  factsAt,
  isSecretAt,
  presenceOf,
} from '../src/core/facts.ts';
import type { Fact } from '../src/core/types.ts';
import { ThinkFilter } from '../src/llm/think.ts';

describe('tokens', () => {
  it('中文按字计，英文按约 3.5 字符一个', () => {
    expect(rawTokenEstimate('你好世界')).toBe(4);
    expect(rawTokenEstimate('abcdefg')).toBe(2);
    expect(makeEstimator(2)('你好')).toBe(4);
    expect(countWords('林舟 走了。')).toBe(5);
  });
  it('校准系数平滑更新并有上下限', () => {
    expect(calibrateRatio(1, 1000, 1000)).toBeCloseTo(1);
    expect(calibrateRatio(1, 1000, 2000)).toBeCloseTo(1.3);
    expect(calibrateRatio(2.5, 10, 10000)).toBeLessThanOrEqual(2.5);
  });
});

describe('text', () => {
  it('按句切分并保留右引号', () => {
    const s = splitSentences('他说：“走吧。”她没动！然后呢');
    expect(s.map((x) => x.text)).toEqual(['他说：“走吧。”', '她没动！', '然后呢']);
  });
  it('从段落边界取结尾', () => {
    const t = '第一段很长很长。\n第二段。\n第三段。';
    expect(tailByParagraph(t, 9)).toBe('第二段。\n第三段。');
    expect(tailByParagraph('一句。二句。三句。', 6)).toBe('二句。三句。');
  });
  it('clip 与 firstSentence', () => {
    expect(clip('一二三四五。六七八九十', 8)).toBe('一二三四五。……');
    expect(firstSentence('他来了。她走了。')).toBe('他来了。');
  });
  it('locate 忽略标点差异', () => {
    const t = '他推开门，雨打在脸上。';
    expect(locate(t, '雨打在脸上')).toEqual({ start: 5, end: 10 });
    expect(locate(t, '推开门 雨打在脸上')).toEqual({ start: 1, end: 10 });
    expect(locate(t, '完全不存在的句子')).toBeNull();
  });
});

describe('json', () => {
  it('去掉思考块（含缺失开头标记的情况）', () => {
    expect(stripThink('<think>想想</think>正文')).toBe('正文');
    expect(stripThink('想想</think>正文')).toBe('正文');
  });
  it('从各种包装里取出 JSON', () => {
    expect(extractJson('```json\n{"a":1}\n```')).toEqual({ a: 1 });
    expect(extractJson('好的，结果如下：{"a":[1,2,],}谢谢')).toEqual({ a: [1, 2] });
    expect(extractJson('<think>{"x":0}</think>{"a":"}"}')).toEqual({ a: '}' });
    expect(() => extractJson('没有 JSON')).toThrow();
  });
});

describe('ThinkFilter', () => {
  it('标签被拆开也能过滤', () => {
    const f = new ThinkFilter();
    const out =
      ['前', '<th', 'ink>想', '法</thi', 'nk>后', '面<', '!'].map((c) => f.push(c)).join('') +
      f.flush();
    expect(out).toBe('前后面<!');
  });
});

const fact = (p: Partial<Fact>): Fact => ({
  id: 'f',
  novelId: 'n',
  entityId: 'e',
  attribute: '状态',
  value: '活着',
  afterChapterId: null,
  untilChapterId: null,
  secret: false,
  revealAfterChapterId: null,
  source: 'user',
  note: '',
  createdAt: '',
  ...p,
});

describe('facts 账本', () => {
  const order = chapterOrderOf([
    { id: 'c1', idx: 1 },
    { id: 'c2', idx: 2 },
    { id: 'c3', idx: 3 },
  ]);
  it('在某章之后成立 / 不再成立', () => {
    const alive = fact({ id: 'a', untilChapterId: 'c2' });
    const dead = fact({ id: 'd', value: '死亡', afterChapterId: 'c2' });
    expect([1, 2, 3].map((i) => factVisibleAt(alive, i, order))).toEqual([true, true, false]);
    expect([1, 2, 3].map((i) => factVisibleAt(dead, i, order))).toEqual([false, false, true]);
    expect(factsAt([alive, dead], 3, order).map((f) => f.id)).toEqual(['d']);
  });
  it('秘密在揭示章之后公开', () => {
    const s = fact({ secret: true, revealAfterChapterId: 'c1' });
    expect(isSecretAt(s, 1, order)).toBe(true);
    expect(isSecretAt(s, 2, order)).toBe(false);
  });
  it('引用的章节不存在时按无边界处理', () => {
    expect(factVisibleAt(fact({ afterChapterId: 'gone' }), 1, order)).toBe(true);
  });
  it('presenceOf 识别死亡与不在场', () => {
    expect(presenceOf([fact({ value: '已死亡' })]).state).toBe('dead');
    expect(presenceOf([fact({ value: '假死，藏在城外' })]).state).toBe('present');
    expect(presenceOf([fact({ attribute: '位置', value: '下落不明' })]).state).toBe('absent');
    expect(presenceOf([fact({ attribute: '伤势', value: '死里逃生' })]).state).toBe('present');
  });
});
