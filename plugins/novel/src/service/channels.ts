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
const num = (p: P, k: string): number | undefined => (typeof p[k] === 'number' ? p[k] : undefined);

export const METHODS: Record<string, Handler> = {
  // 作品
  /** 列作品前把「最近删除」里放满 7 天的彻底删掉。 */
  listNovels: (_s, st) => {
    st.purgeTrashedNovels();
    return st.listNovels();
  },
  getNovel: (_s, st, p) => st.getNovel(id(p)),
  createNovel: (_s, st, p) => st.createNovel(obj(p, 'data')),
  updateNovel: (_s, st, p) => st.updateNovel(id(p), obj(p, 'patch')),
  deleteNovel: (_s, st, p) => st.deleteNovel(id(p)),
  /** 界面上的「删除作品」：进「最近删除」，能撤销。 */
  trashNovel: (_s, st, p) => st.trashNovel(id(p)),
  restoreNovel: (_s, st, p) => st.restoreNovel(id(p)),
  /** 作品列表底部「最近删除」：先把放满 7 天的彻底删掉再列。 */
  listTrashedNovels: (_s, st) => {
    st.purgeTrashedNovels();
    return st.listTrashedNovels();
  },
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
  createEntity: (_s, st, p) => st.createEntity(id(p, 'novelId'), obj(p, 'data') as never),
  updateEntity: (_s, st, p) => st.updateEntity(id(p), obj(p, 'patch')),
  deleteEntity: (_s, st, p) => st.deleteEntity(id(p)),
  listRules: (_s, st, p) => st.listRules(id(p, 'novelId')),
  createRule: (_s, st, p) => st.createRule(id(p, 'novelId'), obj(p, 'data') as never),
  updateRule: (_s, st, p) => st.updateRule(id(p), obj(p, 'patch')),
  deleteRule: (_s, st, p) => st.deleteRule(id(p)),
  listFacts: (_s, st, p) =>
    st.listFacts(id(p, 'novelId'), typeof p.entityId === 'string' ? p.entityId : undefined),
  createFact: (_s, st, p) => st.createFact(id(p, 'novelId'), obj(p, 'data') as never),
  updateFact: (_s, st, p) => st.updateFact(id(p), obj(p, 'patch')),
  deleteFact: (_s, st, p) => st.deleteFact(id(p)),
  listThreads: (_s, st, p) => st.listThreads(id(p, 'novelId')),
  createThread: (_s, st, p) => st.createThread(id(p, 'novelId'), obj(p, 'data') as never),
  updateThread: (_s, st, p) => st.updateThread(id(p), obj(p, 'patch')),
  deleteThread: (_s, st, p) => st.deleteThread(id(p)),

  // 大纲
  listArcs: (_s, st, p) => st.listArcs(id(p, 'novelId')),
  createArc: (_s, st, p) => st.createArc(id(p, 'novelId'), obj(p, 'data')),
  updateArc: (_s, st, p) => st.updateArc(id(p), obj(p, 'patch')),
  deleteArc: (_s, st, p) => st.deleteArc(id(p)),
  listChapters: (_s, st, p) => st.listChapters(id(p, 'novelId')),
  createChapter: (_s, st, p) =>
    st.createChapter(id(p, 'novelId'), obj(p, 'data'), num(p, 'position')),
  updateChapter: (_s, st, p) => st.updateChapter(id(p), obj(p, 'patch')),
  moveChapter: (_s, st, p) => st.moveChapter(id(p), num(p, 'toIdx') ?? 1),
  deleteChapter: (_s, st, p) => st.deleteChapter(id(p)),
  listScenes: (_s, st, p) => st.listScenes(id(p, 'chapterId')),
  getScene: (_s, st, p) => st.getScene(id(p)),
  createScene: (_s, st, p) =>
    st.createScene(id(p, 'chapterId'), obj(p, 'data'), num(p, 'position')),
  updateScene: (_s, st, p) => st.updateScene(id(p), obj(p, 'patch')),
  moveScene: (_s, st, p) => st.moveScene(id(p), id(p, 'chapterId'), num(p, 'toIdx') ?? 1),
  deleteScene: (_s, st, p) => st.deleteScene(id(p)),
  saveSceneText: (s, _st, p) => s.saveSceneText(p as never),
  listVersions: (_s, st, p) => st.listVersions(id(p, 'sceneId'), num(p, 'limit')),
  restoreVersion: (s, _st, p) => s.restoreVersion(p as never),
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
  previewContext: (s, _st, p) => s.previewContext(p as never),
  generateScene: (s, _st, p) => s.generateScene(p as never),
  generateOpenings: (s, _st, p) => s.generateOpenings(p as never),
  applyOpening: (s, _st, p) => s.applyOpening(p as never),
  abort: (s, _st, p) => s.abort(id(p, 'requestId')),
  runLocalChecks: (s, _st, p) => s.runLocalChecks(p as never),
  runModelReview: (s, _st, p) => s.runModelReview(p as never),
  reviseFlagged: (s, _st, p) => s.reviseFlagged(p as never),
  applyReplacements: (s, _st, p) => s.applyReplacements(p as never),

  // 定稿回写
  extractChapter: (s, _st, p) => s.extractChapter(p as never),
  listProposals: (s, _st, p) => s.listProposals(p as never),
  resolveProposal: (s, _st, p) => s.resolveProposal(p as never),

  // 策划
  suggestPremises: (s, _st, p) => s.suggestPremises(p as never),
  buildStyleGuide: (s, _st, p) => s.buildStyleGuide(p as never),
  styleTrial: (s, _st, p) => s.styleTrial(p as never),
  suggestArcs: (s, _st, p) => s.suggestArcs(p as never),
  suggestChapters: (s, _st, p) => s.suggestChapters(p as never),
  suggestScenes: (s, _st, p) => s.suggestScenes(p as never),

  // 模型与用量
  listProfiles: (s) => s.listProfiles(),
  createProfile: (s, _st, p) => s.createProfile(obj(p, 'data') as never),
  updateProfile: (s, _st, p) => s.updateProfile(id(p), obj(p, 'patch')),
  deleteProfile: (s, _st, p) => s.deleteProfile(id(p)),
  listModelServices: (s) => s.listModelServices(),
  testProfile: (s, _st, p) => s.testProfile(id(p, 'profileId')),
  getRoles: (s) => s.getRoles(),
  setRoles: (s, _st, p) => s.setRoles(obj(p, 'roles')),
  getBudget: (s) => s.getBudget(),
  setBudget: (s, _st, p) => s.setBudget((p.budget ?? null) as never),
  usageSummary: (s) => s.usageSummary(),
};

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
