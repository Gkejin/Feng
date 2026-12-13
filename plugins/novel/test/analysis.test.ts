import { describe, expect, it } from 'vitest';
import { detectAiFlavor, sentencesWithIssues } from '../src/core/analysis/aiFlavor.ts';
import { checkConsistency } from '../src/core/analysis/consistency.ts';
import { commonRuns, recurringPhrases } from '../src/core/analysis/repetition.ts';
import { chapterOrderOf } from '../src/core/facts.ts';
import { memStore, seedNovel } from './helpers.ts';

describe('去 AI 味检测', () => {
  it('标出套话并给出位置', () => {
    const t = '他嘴角微微上扬，眼中闪过一丝狡黠。她深吸一口气。';
    const issues = detectAiFlavor(t);
    const cats = issues.map((i) => i.category);
    expect(cats.filter((c) => c === 'cliche').length).toBeGreaterThanOrEqual(3);
    const first = issues[0]!;
    expect(t.slice(first.start, first.end)).toBe(first.quote);
  });
  it('白名单里的说法不报', () => {
    const issues = detectAiFlavor('她深吸一口气。', { allowPhrases: ['深吸一口气'] });
    expect(issues.filter((i) => i.category === 'cliche')).toHaveLength(0);
  });
  it('作品自定义禁用说法', () => {
    const issues = detectAiFlavor('他咧嘴一笑，又咧嘴一笑。', { extraPhrases: ['咧嘴一笑'] });
    expect(issues.filter((i) => i.message.includes('咧嘴一笑'))).toHaveLength(2);
  });
  it('模板句只有扎堆时才报', () => {
    const one = '这不是风，而是人。' + '他走了很远的路。'.repeat(150);
    expect(detectAiFlavor(one).filter((i) => i.category === 'template')).toHaveLength(0);
    const many = '这不是风，而是人。那不是雨，而是泪。';
    expect(detectAiFlavor(many).filter((i) => i.category === 'template').length).toBe(2);
  });
  it('结尾升华', () => {
    const t = '他关上门。\n这一刻，他终于明白了命运的意义。';
    expect(detectAiFlavor(t).some((i) => i.category === 'ending')).toBe(true);
  });
  it('句长单调', () => {
    const t = '他走到门口停下。'.repeat(20);
    expect(detectAiFlavor(t).some((i) => i.category === 'monotone')).toBe(true);
  });
  it('跨章复读与照抄样本', () => {
    const prev = '雨水顺着屋檐一串串往下掉，砸在青石板上。';
    const t = '天黑了。雨水顺着屋檐一串串往下掉，砸在青石板上。他没动。';
    const issues = detectAiFlavor(t, {
      recentTexts: [prev],
      styleSamples: ['砸在青石板上，溅起的水花打湿了裤脚，像一串串往下掉的珠子'],
    });
    expect(issues.some((i) => i.category === 'repetition')).toBe(true);
    expect(detectAiFlavor(t, { styleSamples: [prev] }).some((i) => i.category === 'copy')).toBe(
      true,
    );
  });
  it('把问题归到句子', () => {
    const t = '他走了。她深吸一口气。天亮了。';
    const s = sentencesWithIssues(t, detectAiFlavor(t));
    expect(s).toHaveLength(1);
    expect(s[0]!.text).toBe('她深吸一口气。');
  });
});

describe('重复片段', () => {
  it('commonRuns 找出公共片段', () => {
    const r = commonRuns('甲乙丙丁戊己庚辛壬癸', '子丑乙丙丁戊己庚辛寅', 6);
    expect(r[0]!.text).toBe('乙丙丁戊己庚辛');
  });
  it('recurringPhrases 排除人名', () => {
    const texts = [
      '林舟推开门。冷风灌进来，他缩了缩脖子。',
      '冷风灌进来，他缩了缩脖子。林舟没说话。',
    ];
    const p = recurringPhrases(texts, { exclude: ['林舟'] });
    expect(p.length).toBeGreaterThan(0);
    expect(p.every((x) => !x.includes('林舟'))).toBe(true);
  });
});

describe('一致性检查', () => {
  it('死人出场、名单外人物、不能揭示、字数', () => {
    const st = memStore();
    const b = seedNovel(st);
    st.createFact(b.novel.id, {
      entityId: b.xiaoyu.id,
      attribute: '状态',
      value: '已死亡',
      afterChapterId: b.ch1.id,
    });
    const scene = st.updateScene(b.s2.id, {
      mustAvoid: ['船帮'],
      mustInclude: ['船票'],
      targetWords: 2000,
    });
    const text = '林舟进了货栈。林小雨站在柜台后面。周老板笑了。门外的老刘探头。船帮的人来了。';
    const issues = checkConsistency({
      text,
      scene,
      chapterIdx: 2,
      order: chapterOrderOf(st.listChapters(b.novel.id)),
      entities: st.listEntities(b.novel.id),
      facts: st.listFacts(b.novel.id),
    });
    const cats = issues.map((i) => i.category);
    expect(cats).toContain('dead_character');
    expect(cats).toContain('reveal');
    expect(cats).toContain('missing_info');
    expect(cats).toContain('word_count');
    // 死亡的人物不重复报“名单外”
    expect(issues.filter((i) => i.quote === '林小雨')).toHaveLength(1);
  });
  it('回忆里提到死人不报', () => {
    const st = memStore();
    const b = seedNovel(st);
    st.createFact(b.novel.id, { entityId: b.xiaoyu.id, attribute: '状态', value: '已死亡' });
    const issues = checkConsistency({
      text: '他想起林小雨小时候的样子。',
      scene: st.getScene(b.s2.id),
      chapterIdx: 2,
      order: chapterOrderOf(st.listChapters(b.novel.id)),
      entities: st.listEntities(b.novel.id),
      facts: st.listFacts(b.novel.id),
    });
    expect(
      issues.filter((i) => i.category === 'dead_character' || i.category === 'off_cast'),
    ).toHaveLength(0);
  });
  it('未登记的专有名词', () => {
    const st = memStore();
    const b = seedNovel(st);
    const issues = checkConsistency({
      text: '他听说过青龙帮。青龙帮在码头很有名。',
      scene: st.getScene(b.s2.id),
      chapterIdx: 2,
      order: chapterOrderOf(st.listChapters(b.novel.id)),
      entities: st.listEntities(b.novel.id),
      facts: [],
    });
    expect(issues.some((i) => i.category === 'unknown_term' && i.quote?.includes('青龙帮'))).toBe(
      true,
    );
  });
});
