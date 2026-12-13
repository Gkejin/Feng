import { describe, expect, it } from 'vitest';
import { assembleSceneContext, type SceneContextInput } from '../src/core/context.ts';
import { memStore, seedNovel } from './helpers.ts';

function inputFor(over: Partial<SceneContextInput> = {}): SceneContextInput {
  const st = memStore();
  const b = seedNovel(st);
  st.createFact(b.novel.id, { entityId: b.linzhou.id, attribute: '伤势', value: '左手被缆绳勒伤' });
  st.createFact(b.novel.id, {
    entityId: b.laozhou.id,
    attribute: '秘密',
    value: '把小雨卖给了船帮',
    secret: true,
  });
  st.createFact(b.novel.id, {
    entityId: b.laozhou.id,
    attribute: '状态',
    value: '在货栈',
    afterChapterId: b.ch2.id,
  });
  const th = st.createThread(b.novel.id, {
    title: '半张船票',
    description: '桌上的半张船票',
    status: 'open',
    plantChapterId: b.ch1.id,
    payoffChapterId: b.ch2.id,
  });
  const scene = st.updateScene(b.s2.id, { threadIds: [th.id] });
  const chapter = st.getChapter(b.ch2.id);
  return {
    novel: st.getNovel(b.novel.id),
    rules: st.listRules(b.novel.id),
    arcs: [],
    chapters: st.listChapters(b.novel.id),
    chapter,
    scene,
    scenesInChapter: st.listScenes(chapter.id),
    previousText: st.getScene(b.s1.id).text,
    entities: st.listEntities(b.novel.id),
    facts: st.listFacts(b.novel.id),
    threads: st.listThreads(b.novel.id),
    avoidPhrases: ['深吸一口气'],
    mode: 'fresh',
    ...over,
  };
}

describe('assembleSceneContext', () => {
  it('稳定内容在 system，场景卡和任务在最后', () => {
    const { messages, report } = assembleSceneContext(inputFor());
    expect(messages).toHaveLength(2);
    const [sys, user] = messages;
    expect(sys!.content).toContain('写作规则'.slice(0, 0));
    expect(sys!.content).toContain('雾港没有电话');
    expect(user!.content.indexOf('【场景卡】')).toBeGreaterThan(
      user!.content.indexOf('【上一段原文】'),
    );
    expect(user!.content.trim().endsWith(messages[1]!.content.split('【任务】\n')[1]!.trim())).toBe(
      true,
    );
    expect(user!.content).toContain('左手被缆绳勒伤');
    expect(user!.content).toContain('【读者未知】秘密：把小雨卖给了船帮');
    // ch2 之后才成立的状态，写 ch2 时不可见
    expect(user!.content).not.toContain('在货栈');
    expect(user!.content).toContain('半张船票');
    expect(user!.content).toContain('计划在本章回收');
    expect(user!.content).toContain('深吸一口气');
    expect(report.totalTokens).toBeLessThanOrEqual(report.budget);
    expect(report.warnings).toEqual([]);
  });

  it('同章前面的场景只给一句话，相关条目按提及带入', () => {
    const { messages } = assembleSceneContext(inputFor());
    expect(messages[1]!.content).toContain('七号码头（地点）');
    expect(messages[1]!.content).toContain('第 1 章《雾起》');
  });

  it('超预算时先缩后删，必带内容不动', () => {
    const base = inputFor();
    const long = '雾很大。'.repeat(800);
    const full = assembleSceneContext({ ...base, previousText: long }, { budget: 100000 });
    const tight = assembleSceneContext({ ...base, previousText: long }, { budget: 1250 });
    const prevFull = full.report.items.find((i) => i.key === 'previous')!;
    const prevTight = tight.report.items.find((i) => i.key === 'previous')!;
    expect(prevTight.dropped).toBe(false);
    expect(prevTight.shrunk).toBe(true);
    expect(prevTight.tokens).toBeLessThan(prevFull.tokens);
    const dropped = tight.report.items.filter((i) => i.dropped).map((i) => i.key);
    expect(dropped).toContain('avoid');
    expect(tight.report.items.filter((i) => i.required).every((i) => !i.dropped)).toBe(true);
    expect(tight.report.totalTokens).toBeLessThanOrEqual(1250);
    // 优先级低的先删：软规则比上一段原文先被删掉
    expect(dropped).toContain('world:soft');
  });

  it('必带内容本身超预算时给出提示', () => {
    const r = assembleSceneContext(inputFor(), { budget: 50 });
    expect(r.report.warnings[0]).toContain('必带资料已超出预算');
  });

  it('钉住的条目不会被删，排除的条目不出现', () => {
    const base = inputFor({ overrides: { pinned: ['world:soft'], excluded: ['avoid'] } });
    const r = assembleSceneContext(base, { budget: 600 });
    expect(r.report.items.find((i) => i.key === 'world:soft')!.dropped).toBe(false);
    expect(r.report.items.find((i) => i.key === 'avoid')!.dropped).toBe(true);
    expect(r.messages[1]!.content).not.toContain('【本场避免】');
  });

  it('续写模式使用剩余字数', () => {
    const r = assembleSceneContext(
      inputFor({ mode: 'continue', previousText: '林舟推门进去。', targetWords: 400 }),
    );
    expect(r.messages[1]!.content).toContain('400');
    expect(r.report.items.find((i) => i.key === 'previous')!.label).toBe('本场已写部分末尾');
  });
});
