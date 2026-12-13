import { describe, expect, it } from 'vitest';
import { NovelService, type NovelEvent } from '../src/service/service.ts';
import { LlmError } from '../src/llm/types.ts';
import { FakeGateway, FakeLlm, memStore, seedNovel, service, type Script } from './helpers.ts';

async function setup(
  script: Script[],
  opts: { pricing?: boolean; segmentWords?: number; gateway?: FakeGateway } = {},
) {
  const store = memStore();
  const b = seedNovel(store);
  const events: NovelEvent[] = [];
  const llm = new FakeLlm(script, opts.segmentWords);
  const models = opts.gateway ?? new FakeGateway();
  let now = Date.parse('2026-12-12T08:00:00Z');
  const svc = new NovelService({
    store,
    models,
    emit: (e) => events.push(e),
    llmFactory: () => llm,
    saveIntervalMs: 0,
    clock: () => (now += 10),
  });
  await svc.createProfile({
    name: '测试',
    serviceId: 'svc',
    model: 'm',
    ...(opts.pricing
      ? { pricing: { input: 1000, cachedInput: 100, output: 2000, currency: 'CNY' } }
      : {}),
  });
  return { store, b, svc, events, llm, models };
}

describe('NovelService · 模型配置', () => {
  it('模型只记风的服务编号和模型名，第一个自动担任各角色', async () => {
    const { svc } = await setup([]);
    const [p] = await svc.listProfiles();
    expect(p!.serviceName).toBe('测试服务');
    expect(p!.available).toBe(true);
    expect(p!.viaHost).toBe(true);
    expect(JSON.stringify(p)).not.toMatch(/key|secret/iu);
    expect(svc.getRoles().writer).toBe(p!.id);
  });

  it('服务被删、被关、没存密钥时说明原因', async () => {
    const gateway = new FakeGateway([service({ keyState: 'unconfigured' })]);
    const { svc } = await setup([], { gateway });
    expect((await svc.listProfiles())[0]!.problem).toContain('还没存密钥');
    gateway.list = [service({ enabled: false })];
    expect((await svc.listProfiles())[0]!.problem).toContain('已关闭');
    gateway.list = [];
    const p = (await svc.listProfiles())[0]!;
    expect(p.available).toBe(false);
    expect(p.problem).toContain('找不到');
    await expect(
      svc.generateScene({ sceneId: (await setup([])).b.s2.id, requestId: 'x' }),
    ).rejects.toBeTruthy();
  });

  it('服务清单不带地址', async () => {
    const { svc } = await setup([]);
    const list = await svc.listModelServices();
    expect(list[0]).not.toHaveProperty('baseUrl');
    expect(list[0]!.models).toEqual(['m1']);
  });

  it('不在风的服务清单里的编号不能建模型', async () => {
    const { svc } = await setup([]);
    await expect(svc.createProfile({ name: 'x', serviceId: 'nope', model: 'm' })).rejects.toThrow();
  });
});

describe('NovelService · 分段写', () => {
  it('经本体代发时长场景分几段接着写，字数和花费累加', async () => {
    const { svc, store, b, events, llm } = await setup(['第一段。', '第二段。', '第三段。'], {
      segmentWords: 400,
    });
    store.updateScene(b.s2.id, { targetWords: 1100 });
    const r = await svc.generateScene({ sceneId: b.s2.id, requestId: 'seg' });
    expect(r.status).toBe('ok');
    expect(llm.requests).toHaveLength(3);
    expect(store.getScene(b.s2.id).text).toBe('第一段。\n第二段。\n第三段。');
    const segs = events.filter((e) => e.type === 'segment');
    expect(segs.map((e) => (e.type === 'segment' ? e.index : 0))).toEqual([1, 2, 3]);
    // 前两段不许收尾，最后一段照常写到结果
    expect(llm.requests[0]!.messages.map((m) => m.content).join('\n')).toContain('分几段写');
    expect(llm.requests[2]!.messages.map((m) => m.content).join('\n')).not.toContain('分几段写');
    expect(r.outputTokens).toBe(1500);
  });

  it('短场景不分段', async () => {
    const { svc, store, b, llm } = await setup(['一段写完。'], { segmentWords: 800 });
    store.updateScene(b.s2.id, { targetWords: 900 });
    await svc.generateScene({ sceneId: b.s2.id, requestId: 'one' });
    expect(llm.requests).toHaveLength(1);
  });
});

describe('NovelService · 执笔', () => {
  it('写一场：流式推送、存盘、留版本、跑本地检查', async () => {
    const { svc, store, b, events, llm } = await setup([
      { text: '周老板没抬头。\n他深吸一口气，把账本合上。' },
    ]);
    const r = await svc.generateScene({ sceneId: b.s2.id, requestId: 'r1' });
    expect(r.status).toBe('ok');
    expect(store.getScene(b.s2.id).text).toBe('周老板没抬头。\n他深吸一口气，把账本合上。');
    expect(store.getScene(b.s2.id).status).toBe('draft');
    expect(events.some((e) => e.type === 'delta')).toBe(true);
    expect(events.some((e) => e.type === 'saved')).toBe(true);
    expect(events.at(-1)).toEqual({ type: 'done', requestId: 'r1' });
    expect(store.listVersions(b.s2.id)[0]!.origin).toBe('ai');
    expect(r.issues.some((i) => i.category === 'cliche')).toBe(true);
    // 上下文：system + user，场景卡在 user 里
    expect(llm.requests[0]!.messages[1]!.content).toContain('林舟看见周老板袖口的船票');
    expect(llm.requests[0]!.maxTokens).toBeGreaterThan(1000);
    expect(store.listGenerations()[0]!.status).toBe('ok');
  });

  it('中途停止：已写部分保留为 partial 版本', async () => {
    const { svc, store, b } = await setup([
      { text: '一二三四五六七八九十', chunks: ['一二三', '四五六', '七八九十'], abortAfter: 2 },
    ]);
    store.updateScene(b.s2.id, { text: '旧正文' });
    const r = await svc.generateScene({ sceneId: b.s2.id, requestId: 'r2' });
    expect(r.status).toBe('aborted');
    expect(store.getScene(b.s2.id).text).toBe('一二三四五六');
    const origins = store.listVersions(b.s2.id).map((v) => v.origin);
    expect(origins).toEqual(['partial', 'user']);
    expect(store.listVersions(b.s2.id)[1]!.text).toBe('旧正文');
    expect(store.listGenerations()[0]!.status).toBe('aborted');
  });

  it('出错时保留已写部分并抛出', async () => {
    const { svc, store, b, events } = await setup([
      { text: '', chunks: ['写了一句。'], error: new LlmError('network') },
    ]);
    await expect(svc.generateScene({ sceneId: b.s2.id, requestId: 'r3' })).rejects.toBeInstanceOf(
      LlmError,
    );
    expect(store.getScene(b.s2.id).text).toBe('写了一句。');
    expect(events.some((e) => e.type === 'error')).toBe(true);
  });

  it('续写接在已有正文后面', async () => {
    const { svc, store, b, llm } = await setup([{ text: '他转身走了。' }]);
    store.updateScene(b.s2.id, { text: '周老板笑了笑。' });
    await svc.generateScene({ sceneId: b.s2.id, mode: 'continue', requestId: 'r4' });
    expect(store.getScene(b.s2.id).text).toBe('周老板笑了笑。\n他转身走了。');
    expect(llm.requests[0]!.messages[1]!.content).toContain('本场已写');
  });

  it('三个开头', async () => {
    const { svc, b, store } = await setup(['{"openings":["甲","乙","丙"]}']);
    const r = await svc.generateOpenings({ sceneId: b.s2.id });
    expect(r.openings).toEqual(['甲', '乙', '丙']);
    svc.applyOpening({ sceneId: b.s2.id, text: '乙' });
    expect(store.getScene(b.s2.id).text).toBe('乙');
  });

  it('每日预算用完后拒绝调用', async () => {
    const { svc, b } = await setup(
      [{ text: '一段。', usage: { inputTokens: 1000, outputTokens: 1000 } }, { text: '又一段。' }],
      { pricing: true },
    );
    svc.setBudget({ amount: 2, currency: 'CNY' });
    await svc.generateScene({ sceneId: b.s2.id, requestId: 'a' });
    expect(svc.usageSummary().today[0]!.cost).toBeCloseTo(3);
    await expect(svc.generateScene({ sceneId: b.s2.id, requestId: 'b' })).rejects.toThrow(
      '每日上限',
    );
  });

  it('根据真实用量校准估算系数', async () => {
    const { svc, b, store } = await setup([
      { text: '好。', usage: { inputTokens: 5000, outputTokens: 10 } },
    ]);
    const before = store.listProfiles()[0]!.tokenRatio;
    await svc.generateScene({ sceneId: b.s2.id, requestId: 'c' });
    expect(store.listProfiles()[0]!.tokenRatio).not.toBe(before);
  });
});

describe('NovelService · 检查与改写', () => {
  it('审稿结果按引文定位，找不到的排最后', async () => {
    const { svc, store, b } = await setup([
      '{"issues":[{"type":"pov","severity":"warn","quote":"不存在的句子xx","problem":"p1"},{"type":"contradiction","severity":"error","quote":"林舟用左手提起箱子","problem":"左手有伤","suggestion":"换右手"}]}',
    ]);
    store.updateScene(b.s2.id, { text: '他走进去。林舟用左手提起箱子。' });
    const issues = await svc.runModelReview({ sceneId: b.s2.id });
    expect(issues[0]!.located).toBe(true);
    expect(issues[0]!.start).toBe(5);
    expect(issues[1]!.located).toBe(false);
  });

  it('批量改写返回替换建议，应用前核对原文', async () => {
    const { svc, store, b } = await setup(['{"rewrites":[{"id":1,"text":"他把手按在柜台上。"}]}']);
    store.updateScene(b.s2.id, { text: '他走进去。他深吸一口气。周老板没说话。' });
    const issues = svc.runLocalChecks({ sceneId: b.s2.id });
    const reps = await svc.reviseFlagged({ sceneId: b.s2.id, issues });
    expect(reps).toEqual([
      { start: 5, end: 12, original: '他深吸一口气。', replacement: '他把手按在柜台上。' },
    ]);
    const r = svc.applyReplacements({ sceneId: b.s2.id, replacements: reps });
    expect(r.applied).toBe(1);
    expect(store.getScene(b.s2.id).text).toBe('他走进去。他把手按在柜台上。周老板没说话。');
    // 原文已变：再应用同一批替换会被跳过
    expect(svc.applyReplacements({ sceneId: b.s2.id, replacements: reps }).skipped).toBe(1);
  });
});

describe('NovelService · 定稿回写', () => {
  it('抽取生成提案，接受后写入账本，旧事实在本章后失效', async () => {
    const { svc, store, b } = await setup([
      JSON.stringify({
        summary: '林舟去货栈问话，发现周老板袖口的船票。',
        facts: [
          { entity: '林舟', attribute: '位置', value: '货栈', replaces: '家', secret: false },
          { entity: '黑衣人', attribute: '身份', value: '船帮打手', replaces: '', secret: true },
        ],
        newEntities: [{ kind: 'character', name: '黑衣人', summary: '跟踪林舟的人' }],
        threadsPlanted: [{ title: '袖口船票', description: '周老板袖口露出船票', kind: 'mystery' }],
        threadsAdvanced: [],
        threadsResolved: [{ id: 'nope', note: '无效 id 会被忽略' }],
      }),
    ]);
    const home = store.createFact(b.novel.id, {
      entityId: b.linzhou.id,
      attribute: '位置',
      value: '家',
    });
    store.updateScene(b.s2.id, {
      text: '林舟进了货栈。周老板的袖口露出半张船票。黑衣人站在门外。',
    });
    const props = await svc.extractChapter({ chapterId: b.ch2.id });
    expect(props.map((p) => p.kind)).toEqual([
      'chapter_summary',
      'entity_add',
      'fact_set',
      'fact_set',
      'thread_add',
    ]);

    const linFact = props.find((p) => p.kind === 'fact_set' && p.payload.entityName === '林舟')!;
    expect(linFact.kind === 'fact_set' && linFact.payload.replacesFactId).toBe(home.id);
    svc.resolveProposal({ id: linFact.id, action: 'accept' });
    expect(store.getFact(home.id).untilChapterId).toBe(b.ch2.id);

    const blackFact = props.find(
      (p) => p.kind === 'fact_set' && p.payload.entityName === '黑衣人',
    )!;
    expect(() => svc.resolveProposal({ id: blackFact.id, action: 'accept' })).toThrow(
      '请先确认新条目',
    );
    svc.resolveProposal({ id: props.find((p) => p.kind === 'entity_add')!.id, action: 'accept' });
    svc.resolveProposal({ id: blackFact.id, action: 'accept' });
    const black = store.findEntityByName(b.novel.id, '黑衣人')!;
    expect(store.listFacts(b.novel.id, black.id)[0]!.secret).toBe(true);

    svc.resolveProposal({
      id: props[0]!.id,
      action: 'accept',
      payload: { summary: '作者改过的摘要' },
    });
    expect(store.getChapter(b.ch2.id).summary).toBe('作者改过的摘要');
    svc.resolveProposal({ id: props.find((p) => p.kind === 'thread_add')!.id, action: 'reject' });
    expect(store.listThreads(b.novel.id)).toHaveLength(0);
    expect(svc.listProposals({ novelId: b.novel.id, status: 'pending' })).toHaveLength(0);
  });
});
