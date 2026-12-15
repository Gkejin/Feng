import { describe, expect, it } from 'vitest';
import { factsAt, chapterOrderOf } from '../src/core/facts.ts';
import { MemoryFiles, NOVEL_TRASH_MS, NovelStore } from '../src/store/store.ts';
import { memStore, seedNovel } from './helpers.ts';

describe('NovelStore', () => {
  it('删作品先进「最近删除」：列表不出、撤销原样拿回，放满 7 天才彻底删', () => {
    let t = Date.parse('2026-12-12T00:00:00Z');
    let n = 0;
    const st = NovelStore.memory({
      now: () => new Date(t).toISOString(),
      newId: () => `id${++n}`,
    });
    const a = st.createNovel({ title: '要删的' });
    const b = st.createNovel({ title: '留着的' });
    st.trashNovel(a.id);
    expect(st.listNovels().map((x) => x.title)).toEqual(['留着的']);
    expect(st.restoreNovel(a.id).trashedAt).toBeNull();
    expect(st.listNovels()).toHaveLength(2);
    st.trashNovel(a.id);
    // 「最近删除」列得出来，带着彻底删除的时刻（复审 R13）。
    expect(st.listTrashedNovels().map((x) => [x.title, x.purgeAt])).toEqual([
      ['要删的', new Date(t + NOVEL_TRASH_MS).toISOString()],
    ]);
    t += NOVEL_TRASH_MS - 1000;
    expect(st.purgeTrashedNovels()).toBe(0);
    expect(st.getNovel(a.id).title).toBe('要删的');
    t += 1000;
    expect(st.purgeTrashedNovels()).toBe(1);
    expect(() => st.getNovel(a.id)).toThrow();
    expect(st.getNovel(b.id).title).toBe('留着的');
  });

  it('作品与 JSON 字段读写', () => {
    const st = memStore();
    const n = st.createNovel({ title: 'A', comps: ['活着'], settings: { contextBudget: 8000 } });
    const got = st.getNovel(n.id);
    expect(got.comps).toEqual(['活着']);
    expect(got.settings.contextBudget).toBe(8000);
    expect(got.settings.sceneTargetWords).toBe(2000);
    const u = st.updateNovel(n.id, { settings: { extraPhrases: ['x'] } });
    expect(u.settings.contextBudget).toBe(8000);
    expect(u.settings.extraPhrases).toEqual(['x']);
  });

  it('章节插入、移动后序号连续', () => {
    const st = memStore();
    const b = seedNovel(st);
    const mid = st.createChapter(b.novel.id, { title: '插入' }, 2);
    expect(st.listChapters(b.novel.id).map((c) => c.title)).toEqual(['雾起', '插入', '货栈']);
    st.moveChapter(mid.id, 3);
    expect(st.listChapters(b.novel.id).map((c) => [c.idx, c.title])).toEqual([
      [1, '雾起'],
      [2, '货栈'],
      [3, '插入'],
    ]);
  });

  it('删除章节时账本边界改指前一章', () => {
    const st = memStore();
    const b = seedNovel(st);
    const ch3 = st.createChapter(b.novel.id, { title: '三' });
    const alive = st.createFact(b.novel.id, {
      entityId: b.xiaoyu.id,
      attribute: '状态',
      value: '活着',
      untilChapterId: b.ch2.id,
    });
    const dead = st.createFact(b.novel.id, {
      entityId: b.xiaoyu.id,
      attribute: '状态',
      value: '死亡',
      afterChapterId: b.ch2.id,
    });
    const firstOnly = st.createFact(b.novel.id, {
      entityId: b.linzhou.id,
      attribute: '心情',
      value: '平静',
      untilChapterId: b.ch1.id,
    });
    const th = st.createThread(b.novel.id, { title: 't', payoffChapterId: b.ch2.id });
    st.deleteChapter(b.ch2.id);
    expect(st.getFact(alive.id).untilChapterId).toBe(b.ch1.id);
    expect(st.getFact(dead.id).afterChapterId).toBe(b.ch1.id);
    expect(st.getThread(th.id).payoffChapterId).toBe(b.ch1.id);
    expect(st.listChapters(b.novel.id).map((c) => c.idx)).toEqual([1, 2]);
    // 原第 3 章现在是第 2 章，小雨在这里应当是死亡状态
    const order = chapterOrderOf(st.listChapters(b.novel.id));
    expect(st.getChapter(ch3.id).idx).toBe(2);
    expect(factsAt(st.listFacts(b.novel.id), 2, order, b.xiaoyu.id).map((f) => f.value)).toEqual([
      '死亡',
    ]);
    // 删除第 1 章：只在第 1 章前成立的事实被删除
    st.deleteChapter(b.ch1.id);
    expect(() => st.getFact(firstOnly.id)).toThrow();
    expect(st.getFact(dead.id).afterChapterId).toBeNull();
  });

  it('删除人物时清掉场景卡引用', () => {
    const st = memStore();
    const b = seedNovel(st);
    st.deleteEntity(b.laozhou.id);
    expect(st.getScene(b.s2.id).castIds).toEqual([b.linzhou.id]);
    st.deleteEntity(b.dock.id);
    expect(st.getScene(b.s2.id).locationId).toBeNull();
  });

  it('场景跨章移动并更新字数', () => {
    const st = memStore();
    const b = seedNovel(st);
    st.moveScene(b.s1.id, b.ch2.id, 1);
    expect(st.listScenes(b.ch2.id).map((s) => s.title)).toEqual(['收工', '问话']);
    expect(st.listScenes(b.ch1.id)).toHaveLength(0);
    expect(st.getChapter(b.ch2.id).wordCount).toBeGreaterThan(0);
    expect(st.getChapter(b.ch1.id).wordCount).toBe(0);
  });

  it('版本去重并限制数量', () => {
    const small = NovelStore.memory({ maxVersions: 3 });
    const sb = seedNovel(small);
    for (const t of ['a', 'a', 'b', 'c', 'd', 'e']) small.addVersion(sb.s1.id, t, 'user');
    expect(small.listVersions(sb.s1.id).map((v) => v.text)).toEqual(['e', 'd', 'c']);
  });

  it('事务出错整体回滚，嵌套的内层出错只回滚内层', () => {
    const st = memStore();
    const n = st.createNovel({ title: 'x' });
    expect(() =>
      st.transaction(() => {
        st.createEntity(n.id, { kind: 'character', name: '甲' });
        st.transaction(() => st.createEntity(n.id, { kind: 'character', name: '乙' }));
        throw new Error('boom');
      }),
    ).toThrow('boom');
    expect(st.listEntities(n.id)).toHaveLength(0);
    st.transaction(() => {
      st.createEntity(n.id, { kind: 'character', name: '丙' });
      try {
        st.transaction(() => {
          st.createEntity(n.id, { kind: 'character', name: '丁' });
          throw new Error('inner');
        });
      } catch {
        /* 内层回滚，外层继续 */
      }
    });
    expect(st.listEntities(n.id).map((e) => e.name)).toEqual(['丙']);
  });

  it('模型配置只记服务编号和模型名，没有密钥字段', () => {
    const st = memStore();
    const p = st.createProfile({ name: 'DS', serviceId: 'deepseek', model: 'm' });
    expect(Object.keys(p).some((k) => /key|secret|url/iu.test(k))).toBe(false);
    expect(p.segmentWords).toBe(800);
  });

  it('用量按币种汇总', () => {
    const st = memStore();
    const base = {
      novelId: null,
      sceneId: null,
      role: 'writer' as const,
      profileId: null,
      model: 'm',
      cachedTokens: 0,
      estimated: false,
      durationMs: 1,
      status: 'ok' as const,
      error: null,
      contextReport: null,
    };
    st.addGeneration({ ...base, inputTokens: 10, outputTokens: 5, cost: 0.5, currency: 'CNY' });
    st.addGeneration({ ...base, inputTokens: 10, outputTokens: 5, cost: 0.25, currency: 'CNY' });
    const s = st.spendSince('2000-01-01T00:00:00Z');
    expect(s).toEqual([
      { currency: 'CNY', cost: 0.75, inputTokens: 20, outputTokens: 10, calls: 2 },
    ]);
  });
});

describe('NovelStore · 存成文件', () => {
  const ids = () => {
    let n = 0;
    return { newId: () => `id${++n}`, flushDelayMs: 0 };
  };

  it('按作品、章、场分文件存，重新读出来一样', async () => {
    const files = new MemoryFiles();
    const st = await NovelStore.load(files, ids());
    const b = seedNovel(st);
    st.addVersion(b.s1.id, '旧稿', 'user');
    st.createProfile({ name: 'DS', serviceId: 'deepseek', model: 'm' });
    await st.flush();
    const names = [...files.files.keys()].sort();
    expect(names).toContain('meta.json');
    expect(names).toContain(`novels/${b.novel.id}.json`);
    expect(names).toContain(`chapters/${b.ch1.id}.json`);
    expect(names).toContain(`versions/${b.s1.id}.json`);
    const again = await NovelStore.load(files, ids());
    expect(again.getNovel(b.novel.id).title).toBe('雾港');
    expect(again.listScenes(b.ch2.id).map((s) => s.title)).toEqual(['问话']);
    expect(again.listEntities(b.novel.id)).toHaveLength(4);
    expect(again.listVersions(b.s1.id)[0]!.text).toBe('旧稿');
    expect(again.listProfiles()[0]!.model).toBe('m');
  });

  it('只写改过的文件；删作品连带删掉它的文件', async () => {
    const files = new MemoryFiles();
    const st = await NovelStore.load(files, ids());
    const b = seedNovel(st);
    const keep = st.createNovel({ title: '另一本' });
    await st.flush();
    const writes = files.writes;
    const other = files.files.get(`novels/${keep.id}.json`);
    st.updateScene(b.s1.id, { text: '改了一句。' });
    await st.flush();
    // 只写这一章的场景文件和本书文件（章字数变了），别的书不碰
    expect(files.writes - writes).toBe(2);
    expect(files.files.get(`novels/${keep.id}.json`)).toBe(other);
    st.deleteNovel(b.novel.id);
    await st.flush();
    const names = [...files.files.keys()];
    for (const gone of [
      `novels/${b.novel.id}.json`,
      `chapters/${b.ch1.id}.json`,
      `chapters/${b.ch2.id}.json`,
    ])
      expect(names).not.toContain(gone);
    expect(names).toContain(`novels/${keep.id}.json`);
  });

  it('坏文件不拖垮整个读取', async () => {
    const files = new MemoryFiles();
    const st = await NovelStore.load(files, ids());
    const b = seedNovel(st);
    await st.flush();
    files.files.set(`chapters/${b.ch1.id}.json`, '{坏了');
    const again = await NovelStore.load(files, ids());
    expect(again.getNovel(b.novel.id).title).toBe('雾港');
    expect(again.listScenes(b.ch2.id)).toHaveLength(1);
    expect(again.loadProblems).toHaveLength(1);
    expect(
      [...files.files.keys()].some(
        (k) => k.startsWith('broken/') && files.files.get(k) === '{坏了',
      ),
    ).toBe(true);
    // 坏文件原样留着，不会被当成空章覆盖掉
    expect(files.files.get(`chapters/${b.ch1.id}.json`)).toBe('{坏了');
  });

  it('close 前的改动都写进去', async () => {
    const files = new MemoryFiles();
    const st = await NovelStore.load(files, { flushDelayMs: 10_000 });
    const n = st.createNovel({ title: '临走前' });
    expect(st.pending).toBe(true);
    await st.close();
    const again = await NovelStore.load(files);
    expect(again.getNovel(n.id).title).toBe('临走前');
  });
});
