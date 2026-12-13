/**
 * 界面能调用的方法白名单。界面发 novel/command（op: 'novel.call'，带 method、params、requestId），
 * 这里按名字分发；不在表里的方法一律拒绝。返回值统一包成 {ok, result} 或 {ok:false, error}，
 * 经 novel/state 回给界面。插件碰不到密钥，错误信息里也就不会有密钥。
 */
import { chapterOrderOf, factsAt } from '../core/facts.ts';
import { LlmError } from '../llm/types.ts';
import { NotFoundError, type NovelStore } from '../store/store.ts';
import { BudgetError, UserError, type NovelService } from './service.ts';

type P = Record<string, unknown>;
type Handler = (svc: NovelService, store: NovelStore, p: P) => unknown;

const id = (p: P, k = 'id'): string => {
  const v = p[k];
  if (typeof v !== 'string' || !v) throw new UserError(`缺少参数 ${k}`);
  return v;
};
const obj = (p: P, k: string): P => {
  const v = p[k];
  return v && typeof v === 'object' ? (v as P) : {};
};
const num = (p: P, k: string): number | undefined =>
  typeof p[k] === 'number' ? (p[k] as number) : undefined;

/* eslint-disable @typescript-eslint/no-explicit-any -- 参数在 store/service 内部再校验，这里只做分发 */
export const METHODS: Record<string, Handler> = {
  // 作品
  listNovels: (_s, st) => st.listNovels(),
  getNovel: (_s, st, p) => st.getNovel(id(p)),
  createNovel: (_s, st, p) => st.createNovel(obj(p, 'data') as any),
  updateNovel: (_s, st, p) => st.updateNovel(id(p), obj(p, 'patch') as any),
  deleteNovel: (_s, st, p) => st.deleteNovel(id(p)),
  /** 打开一部作品时一次拿全：设定、大纲、伏笔。正文按场景另取。 */
  loadNovel: (_s, st, p) => {
    const nid = id(p);
    const chapters = st.listChapters(nid);
    return {
      novel: st.getNovel(nid),
      entities: st.listEntities(nid),
      rules: st.listRules(nid),
      facts: st.listFacts(nid),
      threads: st.listThreads(nid),
      arcs: st.listArcs(nid),
      chapters,
      scenes: st
        .listScenesOfNovel(nid)
        .map(({ text, ...rest }) => ({ ...rest, words: text.replace(/\s/gu, '').length })),
    };
  },

  // 设定集
  listEntities: (_s, st, p) => st.listEntities(id(p, 'novelId')),
  createEntity: (_s, st, p) => st.createEntity(id(p, 'novelId'), obj(p, 'data') as any),
  updateEntity: (_s, st, p) => st.updateEntity(id(p), obj(p, 'patch') as any),
  deleteEntity: (_s, st, p) => st.deleteEntity(id(p)),
  listRules: (_s, st, p) => st.listRules(id(p, 'novelId')),
  createRule: (_s, st, p) => st.createRule(id(p, 'novelId'), obj(p, 'data') as any),
  updateRule: (_s, st, p) => st.updateRule(id(p), obj(p, 'patch') as any),
  deleteRule: (_s, st, p) => st.deleteRule(id(p)),
  listFacts: (_s, st, p) =>
    st.listFacts(id(p, 'novelId'), typeof p.entityId === 'string' ? p.entityId : undefined),
  createFact: (_s, st, p) => st.createFact(id(p, 'novelId'), obj(p, 'data') as any),
  updateFact: (_s, st, p) => st.updateFact(id(p), obj(p, 'patch') as any),
  deleteFact: (_s, st, p) => st.deleteFact(id(p)),
  listThreads: (_s, st, p) => st.listThreads(id(p, 'novelId')),
  createThread: (_s, st, p) => st.createThread(id(p, 'novelId'), obj(p, 'data') as any),
  updateThread: (_s, st, p) => st.updateThread(id(p), obj(p, 'patch') as any),
  deleteThread: (_s, st, p) => st.deleteThread(id(p)),

  // 大纲
  listArcs: (_s, st, p) => st.listArcs(id(p, 'novelId')),
  createArc: (_s, st, p) => st.createArc(id(p, 'novelId'), obj(p, 'data') as any),
  updateArc: (_s, st, p) => st.updateArc(id(p), obj(p, 'patch') as any),
  deleteArc: (_s, st, p) => st.deleteArc(id(p)),
  listChapters: (_s, st, p) => st.listChapters(id(p, 'novelId')),
  createChapter: (_s, st, p) =>
    st.createChapter(id(p, 'novelId'), obj(p, 'data') as any, num(p, 'position')),
  updateChapter: (_s, st, p) => st.updateChapter(id(p), obj(p, 'patch') as any),
  moveChapter: (_s, st, p) => st.moveChapter(id(p), num(p, 'toIdx') ?? 1),
  deleteChapter: (_s, st, p) => st.deleteChapter(id(p)),
  listScenes: (_s, st, p) => st.listScenes(id(p, 'chapterId')),
  getScene: (_s, st, p) => st.getScene(id(p)),
  createScene: (_s, st, p) =>
    st.createScene(id(p, 'chapterId'), obj(p, 'data') as any, num(p, 'position')),
  updateScene: (_s, st, p) => st.updateScene(id(p), obj(p, 'patch') as any),
  moveScene: (_s, st, p) => st.moveScene(id(p), id(p, 'chapterId'), num(p, 'toIdx') ?? 1),
  deleteScene: (_s, st, p) => st.deleteScene(id(p)),
  saveSceneText: (s, _st, p) => s.saveSceneText(p as any),
  listVersions: (_s, st, p) => st.listVersions(id(p, 'sceneId'), num(p, 'limit')),
  restoreVersion: (s, _st, p) => s.restoreVersion(p as any),
  factsAt: (_s, st, p) => {
    const nid = id(p, 'novelId');
    const chapters = st.listChapters(nid);
    return factsAt(
      st.listFacts(nid),
      num(p, 'chapterIdx') ?? chapters.length + 1,
      chapterOrderOf(chapters),
    );
  },

  // 执笔与检查
  previewContext: (s, _st, p) => s.previewContext(p as any),
  generateScene: (s, _st, p) => s.generateScene(p as any),
  generateOpenings: (s, _st, p) => s.generateOpenings(p as any),
  applyOpening: (s, _st, p) => s.applyOpening(p as any),
  abort: (s, _st, p) => s.abort(id(p, 'requestId')),
  runLocalChecks: (s, _st, p) => s.runLocalChecks(p as any),
  runModelReview: (s, _st, p) => s.runModelReview(p as any),
  reviseFlagged: (s, _st, p) => s.reviseFlagged(p as any),
  applyReplacements: (s, _st, p) => s.applyReplacements(p as any),

  // 定稿回写
  extractChapter: (s, _st, p) => s.extractChapter(p as any),
  listProposals: (s, _st, p) => s.listProposals(p as any),
  resolveProposal: (s, _st, p) => s.resolveProposal(p as any),

  // 策划
  suggestPremises: (s, _st, p) => s.suggestPremises(p as any),
  buildStyleGuide: (s, _st, p) => s.buildStyleGuide(p as any),
  styleTrial: (s, _st, p) => s.styleTrial(p as any),
  suggestArcs: (s, _st, p) => s.suggestArcs(p as any),
  suggestChapters: (s, _st, p) => s.suggestChapters(p as any),
  suggestScenes: (s, _st, p) => s.suggestScenes(p as any),

  // 模型与用量
  listProfiles: (s) => s.listProfiles(),
  createProfile: (s, _st, p) => s.createProfile(obj(p, 'data') as any),
  updateProfile: (s, _st, p) => s.updateProfile(id(p), obj(p, 'patch') as any),
  deleteProfile: (s, _st, p) => s.deleteProfile(id(p)),
  listModelServices: (s) => s.listModelServices(),
  testProfile: (s, _st, p) => s.testProfile(id(p, 'profileId')),
  getRoles: (s) => s.getRoles(),
  setRoles: (s, _st, p) => s.setRoles(obj(p, 'roles') as any),
  getBudget: (s) => s.getBudget(),
  setBudget: (s, _st, p) => s.setBudget((p.budget ?? null) as any),
  usageSummary: (s) => s.usageSummary(),
};
/* eslint-enable @typescript-eslint/no-explicit-any */

export type MethodName = keyof typeof METHODS;

export type CallResponse =
  { ok: true; result: unknown } | { ok: false; error: { kind: string; message: string } };

export function createDispatcher(svc: NovelService): (payload: unknown) => Promise<CallResponse> {
  return async (payload) => {
    try {
      if (!payload || typeof payload !== 'object') throw new UserError('请求格式不对');
      const { method, params } = payload as { method?: unknown; params?: unknown };
      if (typeof method !== 'string' || !Object.hasOwn(METHODS, method))
        throw new UserError(`不支持的操作：${String(method)}`);
      const p = params && typeof params === 'object' ? (params as P) : {};
      const result = await METHODS[method]!(svc, svc.store, p);
      return { ok: true, result: result ?? null };
    } catch (e) {
      return { ok: false, error: describeError(e) };
    }
  };
}

export function describeError(e: unknown): { kind: string; message: string } {
  if (e instanceof LlmError) return { kind: `llm_${e.kind}`, message: e.message };
  if (e instanceof BudgetError) return { kind: 'budget', message: e.message };
  if (e instanceof NotFoundError) return { kind: 'not_found', message: e.message };
  if (e instanceof UserError) return { kind: 'user', message: e.message };
  if (e && typeof e === 'object' && (e as { name?: string }).name === 'JsonExtractError') {
    return { kind: 'bad_output', message: '模型返回的内容格式不对，可以再试一次。' };
  }
  return { kind: 'internal', message: e instanceof Error ? e.message : String(e) };
}
