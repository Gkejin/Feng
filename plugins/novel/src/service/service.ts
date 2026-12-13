/**
 * 业务层：把存储、上下文组装、检查和模型调用串成写作流程。
 * 界面通过 channels.ts 的白名单调用这里的方法；这里不碰 IPC，也不知道风的存在。
 */
import { detectAiFlavor, sentencesWithIssues } from '../core/analysis/aiFlavor.ts';
import { checkConsistency } from '../core/analysis/consistency.ts';
import { recurringPhrases } from '../core/analysis/repetition.ts';
import { assembleSceneContext, KIND_LABEL, type AssembledContext } from '../core/context.ts';
import { chapterOrderOf, factsAt, isSecretAt } from '../core/facts.ts';
import { asArray, asBool, asRecord, asString, asStringList, extractJson } from '../core/json.ts';
import {
  arcsMessages,
  chaptersMessages,
  extractionMessages,
  maxTokensForWords,
  openingsInstruction,
  premiseMessages,
  reviewMessages,
  rewriteMessages,
  scenesMessages,
  styleGuideMessages,
  styleTrialMessages,
  type RewriteItem,
} from '../core/prompts.ts';
import { locate, splitSentences } from '../core/text.ts';
import { calibrateRatio, countWords, rawTokenEstimate } from '../core/tokens.ts';
import {
  ROLES,
  type ChatMessage,
  type ContextOverrides,
  type ContextReport,
  type DailyBudget,
  type EntityKind,
  type Id,
  type Issue,
  type IssueCategory,
  type LlmProfile,
  type Proposal,
  type ProposalPayloads,
  type Role,
  type RoleAssignment,
  type Scene,
  type Severity,
  type ThreadKind,
} from '../core/types.ts';
import type { Logger } from './logger.ts';
import type {
  GenerateResult,
  NovelEvent,
  ProfileView,
  Replacement,
  ServiceView,
} from '../core/types.ts';

export type {
  GenerateResult,
  NovelEvent,
  ProfileView,
  Replacement,
  ServiceView,
} from '../core/types.ts';
import { defaultLlmFactory, type ModelGateway } from '../llm/gateway.ts';
import type { ModelServiceInfo } from '../core/types.ts';
import { costOf } from '../llm/pricing.ts';
import {
  LlmError,
  type ChatRequest,
  type ChatResult,
  type LlmClient,
  type LlmFactory,
} from '../llm/types.ts';
import type { NewProfile, NewProposal, NovelStore } from '../store/store.ts';

export class BudgetError extends Error {
  constructor(spent: number, budget: DailyBudget) {
    super(
      `今天已花费 ${spent.toFixed(2)} ${budget.currency}，达到每日上限 ${budget.amount} ${budget.currency}。可以在设置里调高上限。`,
    );
    this.name = 'BudgetError';
  }
}

export class UserError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'UserError';
  }
}

export interface ServiceDeps {
  store: NovelStore;
  /** 风的模型服务：列服务、代发请求。 */
  models: ModelGateway;
  emit?: (e: NovelEvent) => void;
  /** 不给就用 defaultLlmFactory(models)。 */
  llmFactory?: LlmFactory;
  logger?: Logger;
  /** 生成过程中多久把已写内容存一次盘，默认 2000ms。 */
  saveIntervalMs?: number;
  /** 当前时间（毫秒），测试用。 */
  clock?: () => number;
}

const REVIEW_CATEGORIES: IssueCategory[] = [
  'contradiction',
  'rule',
  'timeline',
  'character',
  'pov',
  'reveal',
  'pacing',
  'other',
];
const SEVERITIES: Severity[] = ['error', 'warn', 'info'];
const ENTITY_KINDS: EntityKind[] = ['character', 'location', 'faction', 'item', 'concept'];
const THREAD_KINDS: ThreadKind[] = ['foreshadow', 'mystery', 'promise', 'subplot'];

export class NovelService {
  readonly store: NovelStore;
  private readonly models: ModelGateway;
  private readonly emitFn: (e: NovelEvent) => void;
  private readonly factory: LlmFactory;
  private readonly log: Logger | undefined;
  private readonly saveIntervalMs: number;
  private readonly clock: () => number;
  private readonly running = new Map<string, AbortController>();

  constructor(deps: ServiceDeps) {
    this.store = deps.store;
    this.models = deps.models;
    this.emitFn = deps.emit ?? (() => undefined);
    this.factory = deps.llmFactory ?? defaultLlmFactory(deps.models);
    this.log = deps.logger;
    this.saveIntervalMs = deps.saveIntervalMs ?? 2000;
    this.clock = deps.clock ?? (() => Date.now());
  }

  private emit(e: NovelEvent) {
    try {
      this.emitFn(e);
    } catch (err) {
      this.log?.warn('推送事件失败', err);
    }
  }

  // ───────────────────────── 模型配置 ─────────────────────────

  /** 风里配了哪些模型服务（只列开着的；界面拿来选模型）。 */
  async listModelServices(): Promise<ServiceView[]> {
    const list = await this.models.services();
    // 地址只在后台用，不给界面。
    return list.map(({ baseUrl, ...rest }) => {
      void baseUrl;
      return rest;
    });
  }

  private problemOf(p: LlmProfile, service: ModelServiceInfo | undefined): string | null {
    if (!service) return `风的模型服务里找不到“${p.serviceId}”，可能被删了。请重新选模型。`;
    if (!service.enabled) return `风的模型服务“${service.name}”已关闭。`;
    if (service.keyState === 'unconfigured')
      return `“${service.name}”还没存密钥，到风的设置 → 模型服务里存好再试。`;
    if (!p.model.trim()) return '还没选模型名。';
    return null;
  }

  private viewOf(p: LlmProfile, services: ModelServiceInfo[]): ProfileView {
    const service = services.find((x) => x.id === p.serviceId);
    const problem = this.problemOf(p, service);
    const viaHost = !(
      service?.keyless &&
      service.type === 'openai-compatible' &&
      this.models.fetch
    );
    return {
      ...p,
      serviceName: service?.name ?? null,
      available: problem === null,
      problem,
      viaHost,
    };
  }

  async listProfiles(): Promise<ProfileView[]> {
    const services = await this.models.services();
    return this.store.listProfiles().map((p) => this.viewOf(p, services));
  }

  async createProfile(data: NewProfile): Promise<ProfileView> {
    if (!data.serviceId?.trim() || !data.model?.trim())
      throw new UserError('要选一项风的模型服务和一个模型。');
    const services = await this.models.services();
    if (!services.some((x) => x.id === data.serviceId))
      throw new UserError('风的模型服务里没有这一项，先到风的设置 → 模型服务里添加。');
    const p = this.store.createProfile(data);
    // 第一个配置自动承担所有角色。
    const roles = this.getRoles();
    if (!Object.keys(roles).length) this.setRoles(Object.fromEntries(ROLES.map((r) => [r, p.id])));
    return this.viewOf(p, services);
  }

  async updateProfile(id: Id, patch: Partial<NewProfile>): Promise<ProfileView> {
    return this.viewOf(this.store.updateProfile(id, patch), await this.models.services());
  }

  deleteProfile(id: Id): void {
    this.store.getProfile(id);
    this.store.deleteProfile(id);
    const roles = this.getRoles();
    for (const r of ROLES) if (roles[r] === id) delete roles[r];
    this.setRoles(roles);
  }

  /** 找到配置对应的服务，造客户端；用不了时说清原因。 */
  private async clientFor(profile: LlmProfile): Promise<LlmClient> {
    const services = await this.models.services();
    const service = services.find((x) => x.id === profile.serviceId);
    const problem = this.problemOf(profile, service);
    if (problem || !service) throw new UserError(`模型配置“${profile.name}”用不了：${problem}`);
    return this.factory(profile, service);
  }

  getRoles(): RoleAssignment {
    return this.store.getKv<RoleAssignment>('roles', {});
  }

  setRoles(roles: RoleAssignment): RoleAssignment {
    const clean: RoleAssignment = {};
    for (const r of ROLES) {
      const id = roles[r];
      if (id && this.store.profiles.get(id)) clean[r] = id;
    }
    this.store.setKv('roles', clean);
    return clean;
  }

  getBudget(): DailyBudget | null {
    return this.store.getKv<DailyBudget | null>('budget', null);
  }

  setBudget(b: DailyBudget | null): DailyBudget | null {
    const v = b && b.amount > 0 ? { amount: b.amount, currency: b.currency || 'CNY' } : null;
    this.store.setKv('budget', v);
    return v;
  }

  private startOfToday(): string {
    const d = new Date(this.clock());
    d.setHours(0, 0, 0, 0);
    return d.toISOString();
  }

  usageSummary() {
    const today = this.store.spendSince(this.startOfToday());
    const month = this.store.spendSince(new Date(this.clock() - 30 * 86400_000).toISOString());
    return {
      today,
      last30Days: month,
      budget: this.getBudget(),
      recent: this.store.listGenerations(30),
    };
  }

  private profileFor(role: Role): LlmProfile {
    const roles = this.getRoles();
    const id = roles[role] ?? roles.writer;
    const p = id ? this.store.profiles.get(id) : (this.store.listProfiles()[0] ?? null);
    if (!p) throw new UserError('还没有配置模型。请先在设置里从风的模型服务里选一个模型。');
    return p;
  }

  private checkBudget(): void {
    const b = this.getBudget();
    if (!b) return;
    const spent =
      this.store.spendSince(this.startOfToday()).find((s) => s.currency === b.currency)?.cost ?? 0;
    if (spent >= b.amount) throw new BudgetError(spent, b);
  }

  /** 所有模型调用都走这里：选配置、查预算、记用量、校准估算系数。 */
  private async call(
    role: Role,
    req: Omit<ChatRequest, 'signal'>,
    meta: {
      requestId?: string;
      novelId?: Id | null;
      sceneId?: Id | null;
      report?: ContextReport | null;
      client?: LlmClient;
    },
  ): Promise<ChatResult & { cost: number | null; currency: string | null }> {
    const profile = this.profileFor(role);
    const client = meta.client ?? (await this.clientFor(profile));
    this.checkBudget();
    const ctl = new AbortController();
    const requestId = meta.requestId ?? `${role}-${this.clock()}`;
    if (this.running.has(requestId)) throw new UserError('这个请求已经在进行中');
    this.running.set(requestId, ctl);
    const started = this.clock();
    const record = (
      status: 'ok' | 'aborted' | 'error',
      usage: {
        inputTokens: number;
        outputTokens: number;
        cachedTokens: number;
        estimated: boolean;
      },
      model: string,
      error: string | null,
    ) => {
      const cost = costOf(usage, profile.pricing);
      this.store.addGeneration({
        novelId: meta.novelId ?? null,
        sceneId: meta.sceneId ?? null,
        role,
        profileId: profile.id,
        model,
        inputTokens: usage.inputTokens,
        outputTokens: usage.outputTokens,
        cachedTokens: usage.cachedTokens,
        cost,
        currency: profile.pricing?.currency ?? null,
        estimated: usage.estimated,
        durationMs: this.clock() - started,
        status,
        error,
        contextReport: meta.report ?? null,
      });
      return cost;
    };
    try {
      const res = await client.chat({ ...req, signal: ctl.signal });
      const cost = record('ok', res.usage, res.model, null);
      this.learn(profile, req.messages, res);
      return { ...res, cost, currency: profile.pricing?.currency ?? null };
    } catch (thrown) {
      // 宿主注入的客户端可能抛普通的 AbortError，统一成 LlmError。
      const e =
        thrown instanceof LlmError ? thrown : ctl.signal.aborted ? new LlmError('aborted') : thrown;
      const err = e instanceof LlmError ? e : null;
      const partial = err?.partial ?? '';
      const est = {
        inputTokens: req.messages.reduce(
          (n, m) => n + Math.ceil(rawTokenEstimate(m.content) * profile.tokenRatio) + 4,
          0,
        ),
        outputTokens: Math.ceil(rawTokenEstimate(partial) * profile.tokenRatio),
        cachedTokens: 0,
        estimated: true,
      };
      // 没发出去的请求（配置错误、鉴权失败）不计输入费用。
      if (
        err &&
        (err.kind === 'auth' ||
          err.kind === 'config' ||
          err.kind === 'not_found' ||
          err.kind === 'network')
      )
        est.inputTokens = 0;
      record(
        err?.kind === 'aborted' ? 'aborted' : 'error',
        est,
        profile.model,
        e instanceof Error ? e.message : String(e),
      );
      throw e;
    } finally {
      this.running.delete(requestId);
    }
  }

  /** 根据真实用量修正估算系数；服务商不支持的可选参数记下来，下次不再发。 */
  private learn(profile: LlmProfile, messages: ChatMessage[], res: ChatResult): void {
    const patch: Partial<LlmProfile> = {};
    if (!res.usage.estimated && res.usage.inputTokens > 200) {
      const raw = messages.reduce((n, m) => n + rawTokenEstimate(m.content) + 4, 0);
      patch.tokenRatio = calibrateRatio(profile.tokenRatio, raw, res.usage.inputTokens);
    }
    if (res.fallbacks.includes('json_mode')) patch.jsonMode = false;
    if (Object.keys(patch).length) this.store.updateProfile(profile.id, patch);
  }

  abort(requestId: string): { aborted: boolean } {
    const c = this.running.get(requestId);
    if (!c) return { aborted: false };
    c.abort();
    return { aborted: true };
  }

  /** 插件卸载时停掉所有正在写的请求。 */
  abortAll(): number {
    const n = this.running.size;
    for (const c of this.running.values()) c.abort();
    return n;
  }

  async testProfile(
    profileId: Id,
  ): Promise<{ ok: boolean; latencyMs: number; model?: string; message: string }> {
    const profile = this.store.getProfile(profileId);
    const t = this.clock();
    try {
      const client = await this.clientFor(profile);
      const res = await client.chat({
        messages: [{ role: 'user', content: '这是连通性测试，只回复两个字：收到' }],
        maxTokens: 32,
        temperature: 0,
      });
      return {
        ok: true,
        latencyMs: this.clock() - t,
        model: res.model,
        message: `连接成功，模型回复：${res.text.slice(0, 20)}`,
      };
    } catch (e) {
      return {
        ok: false,
        latencyMs: this.clock() - t,
        message: e instanceof Error ? e.message : String(e),
      };
    }
  }

  // ───────────────────────── 上下文 ─────────────────────────

  private chapterText(chapterId: Id): string {
    return this.store
      .listScenes(chapterId)
      .map((s) => s.text.trim())
      .filter(Boolean)
      .join('\n\n');
  }

  private recentChapterTexts(novelId: Id, beforeIdx: number, n = 3): string[] {
    return this.store
      .listChapters(novelId)
      .filter((c) => c.idx < beforeIdx)
      .slice(-n)
      .map((c) => this.chapterText(c.id))
      .filter(Boolean);
  }

  /** 新写时接上一场的结尾；续写时接本场已写部分。 */
  private previousTextFor(scene: Scene, mode: 'fresh' | 'continue'): string {
    if (mode === 'continue') return scene.text;
    const same = this.store
      .listScenes(scene.chapterId)
      .filter((s) => s.idx < scene.idx && s.text.trim());
    if (same.length) return same[same.length - 1]!.text;
    const ch = this.store.getChapter(scene.chapterId);
    const prevCh = this.store
      .listChapters(scene.novelId)
      .filter((c) => c.idx < ch.idx)
      .pop();
    if (!prevCh) return '';
    const prevScenes = this.store.listScenes(prevCh.id).filter((s) => s.text.trim());
    return prevScenes[prevScenes.length - 1]?.text ?? '';
  }

  buildContext(
    sceneId: Id,
    mode: 'fresh' | 'continue' = 'fresh',
    overrides?: ContextOverrides,
    segment?: { targetWords: number; partial: boolean },
  ): AssembledContext {
    const scene = this.store.getScene(sceneId);
    const novel = this.store.getNovel(scene.novelId);
    const chapter = this.store.getChapter(scene.chapterId);
    const entities = this.store.listEntities(novel.id);
    const recent = this.recentChapterTexts(novel.id, chapter.idx);
    const names = entities.flatMap((e) => [e.name, ...e.aliases]);
    const target = scene.targetWords || novel.settings.sceneTargetWords;
    const input = {
      novel,
      rules: this.store.listRules(novel.id),
      arcs: this.store.listArcs(novel.id),
      chapters: this.store.listChapters(novel.id),
      chapter,
      scene,
      scenesInChapter: this.store.listScenes(chapter.id),
      previousText: this.previousTextFor(scene, mode),
      entities,
      facts: this.store.listFacts(novel.id),
      threads: this.store.listThreads(novel.id),
      avoidPhrases: recurringPhrases(recent, { exclude: names }),
      mode,
      ...(overrides ? { overrides } : {}),
      ...(mode === 'continue'
        ? { targetWords: Math.max(300, target - countWords(scene.text)) }
        : {}),
      ...(segment
        ? { targetWords: segment.targetWords, ...(segment.partial ? { partial: true } : {}) }
        : {}),
    };
    const profile = this.store.listProfiles().length ? this.profileFor('writer') : null;
    return assembleSceneContext(
      input,
      profile ? { estimate: (t) => Math.ceil(rawTokenEstimate(t) * profile.tokenRatio) } : {},
    );
  }

  previewContext(params: {
    sceneId: Id;
    mode?: 'fresh' | 'continue';
    overrides?: ContextOverrides;
  }) {
    const { messages, report } = this.buildContext(
      params.sceneId,
      params.mode ?? 'fresh',
      params.overrides,
    );
    return { messages, report };
  }

  // ───────────────────────── 执笔 ─────────────────────────

  /**
   * 写一场（或续写）。生成过程中正文边写边存，中途停止或出错也不会丢。
   * 新写会先把原有正文存成一个版本，再覆盖。
   *
   * 经风本体代发的模型不能流式、单次有时限：目标字数比“每段字数”多出不少时，
   * 分几段写，后一段接着前一段（续写模式），最后一段才收尾。每段写完都存盘并推给界面。
   */
  async generateScene(params: {
    sceneId: Id;
    mode?: 'fresh' | 'continue';
    requestId: string;
    overrides?: ContextOverrides;
  }): Promise<GenerateResult> {
    const mode = params.mode ?? 'fresh';
    const scene = this.store.getScene(params.sceneId);
    const novel = this.store.getNovel(scene.novelId);
    if (mode === 'continue' && !scene.text.trim())
      throw new UserError('这一场还没有正文，不能续写。');
    const target = scene.targetWords || novel.settings.sceneTargetWords;
    const words = mode === 'continue' ? Math.max(300, target - countWords(scene.text)) : target;
    const profile = this.profileFor('writer');
    const client = await this.clientFor(profile);
    const seg = client.segmentWords;
    // 多出两成以内就一次写完，免得为一点点字数多调一次。
    const segmented = seg !== undefined && words > seg * 1.2;
    const plan: number[] = [];
    if (segmented) {
      let left = words;
      while (left > seg * 1.2) {
        plan.push(seg);
        left -= seg;
      }
      plan.push(left);
    } else plan.push(words);

    if (scene.text.trim()) this.store.addVersion(scene.id, scene.text, 'user');
    let base = mode === 'continue' ? scene.text.replace(/\s+$/u, '') + '\n' : '';
    let streamed = '';
    let lastSave = this.clock();
    const save = () => {
      this.store.updateScene(scene.id, { text: base + streamed, status: 'draft' });
      lastSave = this.clock();
      this.emit({
        type: 'saved',
        requestId: params.requestId,
        sceneId: scene.id,
        length: (base + streamed).length,
      });
    };

    let firstReport: ContextReport | null = null;
    let cost: number | null = null;
    let currency: string | null = null;
    let inputTokens = 0;
    let outputTokens = 0;
    let finishReason: string | null = null;
    try {
      for (const [i, part] of plan.entries()) {
        const last = i === plan.length - 1;
        // 第一段按原模式；之后都是接着已写部分续写。
        const partMode = i === 0 ? mode : 'continue';
        if (i > 0) {
          this.store.updateScene(scene.id, { text: base.replace(/\s+$/u, ''), status: 'draft' });
          this.emit({
            type: 'segment',
            requestId: params.requestId,
            sceneId: scene.id,
            index: i + 1,
            total: plan.length,
          });
        } else if (plan.length > 1) {
          this.emit({
            type: 'segment',
            requestId: params.requestId,
            sceneId: scene.id,
            index: 1,
            total: plan.length,
          });
        }
        const ctx = this.buildContext(
          scene.id,
          partMode,
          params.overrides,
          plan.length > 1 ? { targetWords: part, partial: !last } : undefined,
        );
        firstReport ??= ctx.report;
        streamed = '';
        const res = await this.call(
          'writer',
          {
            messages: ctx.messages,
            maxTokens: maxTokensForWords(part, profile.maxTokens),
            onDelta: (d) => {
              streamed += d;
              this.emit({ type: 'delta', requestId: params.requestId, sceneId: scene.id, text: d });
              if (this.clock() - lastSave >= this.saveIntervalMs) save();
            },
          },
          {
            requestId: params.requestId,
            novelId: novel.id,
            sceneId: scene.id,
            report: ctx.report,
            client,
          },
        );
        if (res.cost !== null) cost = (cost ?? 0) + res.cost;
        currency = res.currency;
        inputTokens += res.usage.inputTokens;
        outputTokens += res.usage.outputTokens;
        finishReason = res.finishReason;
        const piece = res.text.trim();
        base = last ? base + piece : base + piece + '\n';
        streamed = '';
        if (!last) save();
      }
      const text = base;
      this.store.updateScene(scene.id, { text, status: 'draft' });
      this.store.addVersion(scene.id, text, 'ai');
      this.emit({ type: 'done', requestId: params.requestId });
      return {
        status: 'ok',
        text,
        issues: this.runLocalChecks({ sceneId: scene.id }),
        report: firstReport!,
        cost,
        currency,
        inputTokens,
        outputTokens,
        finishReason,
      };
    } catch (e) {
      const partial = (e instanceof LlmError && e.partial) || streamed;
      const kept = (base + partial.trim()).replace(/\s+$/u, '');
      const original = mode === 'continue' ? scene.text.replace(/\s+$/u, '') : '';
      if (kept.trim() && kept !== original) {
        this.store.updateScene(scene.id, { text: kept, status: 'draft' });
        this.store.addVersion(scene.id, kept, 'partial');
      }
      if (e instanceof LlmError && e.kind === 'aborted') {
        this.emit({ type: 'done', requestId: params.requestId });
        const text = this.store.getScene(scene.id).text;
        return {
          status: 'aborted',
          text,
          issues: [],
          report: firstReport ?? this.buildContext(scene.id, mode, params.overrides).report,
          cost,
          currency,
          inputTokens,
          outputTokens,
          finishReason: null,
        };
      }
      this.emit({
        type: 'error',
        requestId: params.requestId,
        message: e instanceof Error ? e.message : String(e),
      });
      throw e;
    }
  }

  /** 先要三个不同的开头，作者挑一个再往下写。 */
  async generateOpenings(params: {
    sceneId: Id;
    count?: number;
    requestId?: string;
    overrides?: ContextOverrides;
  }): Promise<{ openings: string[] }> {
    const count = Math.min(Math.max(params.count ?? 3, 2), 5);
    const scene = this.store.getScene(params.sceneId);
    const { messages, report } = this.buildContext(scene.id, 'fresh', params.overrides);
    const last = messages[messages.length - 1]!;
    const msgs: ChatMessage[] = [
      ...messages.slice(0, -1),
      { role: 'user', content: `${last.content}\n\n【本次改为】\n${openingsInstruction(count)}` },
    ];
    const res = await this.call(
      'writer',
      { messages: msgs, json: true, maxTokens: 400 * count + 300 },
      { requestId: params.requestId, novelId: scene.novelId, sceneId: scene.id, report },
    );
    const openings = asStringList(asRecord(extractJson(res.text)).openings)
      .filter(Boolean)
      .slice(0, count);
    if (!openings.length) throw new UserError('模型没有按要求给出开头，可以再试一次。');
    return { openings };
  }

  /** 选定开头：写进正文（原正文先存版本），之后用“续写”接着写。 */
  applyOpening(params: { sceneId: Id; text: string }): Scene {
    const s = this.store.getScene(params.sceneId);
    if (s.text.trim()) this.store.addVersion(s.id, s.text, 'user');
    return this.store.updateScene(s.id, { text: params.text.trim(), status: 'draft' });
  }

  saveSceneText(params: { sceneId: Id; text: string; snapshot?: boolean }): Scene {
    const s = this.store.updateScene(params.sceneId, { text: params.text });
    if (params.snapshot) this.store.addVersion(s.id, s.text, 'user');
    return s;
  }

  restoreVersion(params: { versionId: Id }): Scene {
    const v = this.store.getVersion(params.versionId);
    const s = this.store.getScene(v.sceneId);
    if (s.text.trim()) this.store.addVersion(s.id, s.text, 'user');
    const out = this.store.updateScene(s.id, { text: v.text });
    this.store.addVersion(s.id, v.text, 'restore');
    return out;
  }

  // ───────────────────────── 检查 ─────────────────────────

  runLocalChecks(params: { sceneId: Id; text?: string }): Issue[] {
    const scene = this.store.getScene(params.sceneId);
    const text = params.text ?? scene.text;
    const novel = this.store.getNovel(scene.novelId);
    const chapter = this.store.getChapter(scene.chapterId);
    const chapters = this.store.listChapters(novel.id);
    const sameChapter = this.store
      .listScenes(chapter.id)
      .filter((s) => s.id !== scene.id && s.text.trim())
      .map((s) => s.text);
    const knownText = [
      ...chapters.filter((c) => c.idx < chapter.idx).map((c) => this.chapterText(c.id)),
      ...sameChapter,
    ].join('\n');
    return [
      ...detectAiFlavor(text, {
        extraPhrases: novel.settings.extraPhrases,
        allowPhrases: novel.settings.allowPhrases,
        recentTexts: [...this.recentChapterTexts(novel.id, chapter.idx), ...sameChapter],
        styleSamples: novel.styleSamples.map((s) => s.text),
      }),
      ...checkConsistency({
        text,
        scene,
        chapterIdx: chapter.idx,
        order: chapterOrderOf(chapters),
        entities: this.store.listEntities(novel.id),
        facts: this.store.listFacts(novel.id),
        knownText,
      }),
    ].sort((a, b) => (a.start ?? Infinity) - (b.start ?? Infinity));
  }

  /** 让审稿员找硬伤。引文定位不到的问题排在最后，标记为未定位。 */
  async runModelReview(params: { sceneId: Id; requestId?: string }): Promise<Issue[]> {
    const scene = this.store.getScene(params.sceneId);
    if (!scene.text.trim()) throw new UserError('这一场还没有正文。');
    const chapter = this.store.getChapter(scene.chapterId);
    const chapters = this.store.listChapters(scene.novelId);
    const order = chapterOrderOf(chapters);
    const entities = this.store.listEntities(scene.novelId);
    const facts = this.store.listFacts(scene.novelId);
    const castIds = [scene.povId, ...scene.castIds].filter(Boolean) as Id[];
    const castStates = castIds
      .map((id) => entities.find((e) => e.id === id))
      .filter((e) => !!e)
      .map((e) => {
        const fs = factsAt(facts, chapter.idx, order, e.id)
          .map(
            (f) =>
              `${f.attribute}：${f.value}${isSecretAt(f, chapter.idx, order) ? '（读者未知）' : ''}`,
          )
          .join('；');
        return `- ${e.name}：${e.summary}${fs ? `｜${fs}` : ''}`;
      })
      .join('\n');
    const { messages } = this.buildContext(scene.id, 'fresh');
    const card = messages[1]!.content.split('【场景卡】')[1]?.split('【任务】')[0]?.trim() ?? '';
    const story = chapters
      .filter((c) => c.idx < chapter.idx && c.summary.trim())
      .slice(-5)
      .map((c) => `第 ${c.idx} 章：${c.summary}`)
      .join('\n');
    const msgs = reviewMessages({
      hardRules: this.store
        .listRules(scene.novelId)
        .filter((r) => r.hard)
        .map((r) => r.text),
      castStates,
      sceneCard: card,
      storySoFar: story,
      previousTail: this.previousTextFor(scene, 'fresh').slice(-800),
      draft: scene.text,
    });
    const res = await this.call(
      'checker',
      { messages: msgs, json: true, temperature: 0.2, maxTokens: 2000 },
      { requestId: params.requestId, novelId: scene.novelId, sceneId: scene.id },
    );
    const raw = asArray(asRecord(extractJson(res.text)).issues);
    const issues: Issue[] = raw.map((x, i) => {
      const r = asRecord(x);
      const type = asString(r.type) as IssueCategory;
      const sev = asString(r.severity) as Severity;
      const quote = asString(r.quote);
      const pos = locate(scene.text, quote);
      const it: Issue = {
        id: `model-${i}`,
        source: 'model',
        category: REVIEW_CATEGORIES.includes(type) ? type : 'other',
        severity: SEVERITIES.includes(sev) ? sev : 'warn',
        message: asString(r.problem) || '（未说明）',
        located: !!pos,
      };
      if (quote) it.quote = quote;
      if (pos) Object.assign(it, pos);
      const sug = asString(r.suggestion);
      if (sug) it.suggestion = sug;
      return it;
    });
    return issues.sort(
      (a, b) => Number(b.located) - Number(a.located) || (a.start ?? 0) - (b.start ?? 0),
    );
  }

  /** 把有问题的句子批量交给改写员，返回替换建议（不直接改正文）。 */
  async reviseFlagged(params: {
    sceneId: Id;
    issues: Issue[];
    requestId?: string;
  }): Promise<Replacement[]> {
    const scene = this.store.getScene(params.sceneId);
    const novel = this.store.getNovel(scene.novelId);
    const targets = sentencesWithIssues(scene.text, params.issues).slice(0, 30);
    if (!targets.length) return [];
    const sents = splitSentences(scene.text);
    const items: RewriteItem[] = targets.map((t, i) => {
      const k = sents.findIndex((s) => s.start === t.start);
      return {
        id: i + 1,
        text: t.text,
        problems: t.problems,
        before: k > 0 ? sents[k - 1]!.text : '',
        after: k >= 0 && k + 1 < sents.length ? sents[k + 1]!.text : '',
      };
    });
    const pov = scene.povId ? this.store.entities.get(scene.povId) : null;
    const res = await this.call(
      'reviser',
      {
        messages: rewriteMessages({
          styleGuide: novel.styleGuide,
          povVoice: pov?.voice ?? '',
          items,
        }),
        json: true,
        temperature: 0.7,
        maxTokens: 3000,
      },
      { requestId: params.requestId, novelId: novel.id, sceneId: scene.id },
    );
    const out: Replacement[] = [];
    for (const x of asArray(asRecord(extractJson(res.text)).rewrites)) {
      const r = asRecord(x);
      const id = Number(r.id);
      const t = targets[id - 1];
      const text = asString(r.text).trim();
      if (!t || !text || text === t.text) continue;
      out.push({ start: t.start, end: t.end, original: t.text, replacement: text });
    }
    return out;
  }

  /** 应用替换。先核对原文没有被改过，再从后往前替换。 */
  applyReplacements(params: { sceneId: Id; replacements: Replacement[] }): {
    scene: Scene;
    applied: number;
    skipped: number;
  } {
    const scene = this.store.getScene(params.sceneId);
    let text = scene.text;
    let applied = 0;
    let skipped = 0;
    const list = [...params.replacements].sort((a, b) => b.start - a.start);
    let floor = Infinity;
    for (const r of list) {
      if (r.end > floor || text.slice(r.start, r.end) !== r.original) {
        skipped += 1;
        continue;
      }
      text = text.slice(0, r.start) + r.replacement + text.slice(r.end);
      floor = r.start;
      applied += 1;
    }
    if (applied) {
      this.store.addVersion(scene.id, scene.text, 'user');
      this.store.updateScene(scene.id, { text });
      this.store.addVersion(scene.id, text, 'revise');
    }
    return { scene: this.store.getScene(scene.id), applied, skipped };
  }

  // ───────────────────────── 定稿回写 ─────────────────────────

  /** 章节定稿后，让记录员读一遍，生成待确认的变更（摘要、状态、新条目、伏笔）。 */
  async extractChapter(params: { chapterId: Id; requestId?: string }): Promise<Proposal[]> {
    const chapter = this.store.getChapter(params.chapterId);
    const novel = this.store.getNovel(chapter.novelId);
    const text = this.chapterText(chapter.id);
    if (!text) throw new UserError('这一章还没有正文。');
    const chapters = this.store.listChapters(novel.id);
    const order = chapterOrderOf(chapters);
    const entities = this.store.listEntities(novel.id);
    const facts = this.store.listFacts(novel.id);
    const scenes = this.store.listScenes(chapter.id);
    const castIds = new Set(
      scenes.flatMap((s) => [s.povId, s.locationId, ...s.castIds]).filter(Boolean) as Id[],
    );
    const involved = entities.filter(
      (e) =>
        castIds.has(e.id) || [e.name, ...e.aliases].some((n) => n.length >= 2 && text.includes(n)),
    );
    const openThreads = this.store
      .listThreads(novel.id)
      .filter((t) => t.status === 'open' || t.status === 'planned');
    const msgs = extractionMessages({
      novelTitle: novel.title,
      chapterIdx: chapter.idx,
      chapterTitle: chapter.title,
      chapterText: text,
      entities: involved.map((e) => ({
        name: e.name,
        kind: KIND_LABEL[e.kind],
        state: factsAt(facts, chapter.idx, order, e.id).map((f) => ({
          attribute: f.attribute,
          value: f.value,
        })),
      })),
      openThreads: openThreads.map((t) => ({
        id: t.id,
        title: t.title,
        description: t.description,
      })),
    });
    const res = await this.call(
      'extractor',
      { messages: msgs, json: true, temperature: 0.2, maxTokens: 4000 },
      { requestId: params.requestId, novelId: novel.id },
    );
    const j = asRecord(extractJson(res.text));

    const items: NewProposal[] = [];
    const summary = asString(j.summary).trim();
    if (summary) items.push({ kind: 'chapter_summary', payload: { summary } });

    const newNames = new Set<string>();
    for (const x of asArray(j.newEntities)) {
      const r = asRecord(x);
      const name = asString(r.name).trim();
      if (!name || newNames.has(name) || this.store.findEntityByName(novel.id, name)) continue;
      newNames.add(name);
      const kind = asString(r.kind) as EntityKind;
      items.push({
        kind: 'entity_add',
        payload: {
          kind: ENTITY_KINDS.includes(kind) ? kind : 'concept',
          name,
          summary: asString(r.summary),
        },
      });
    }

    for (const x of asArray(j.facts)) {
      const r = asRecord(x);
      const entityName = asString(r.entity).trim();
      const attribute = asString(r.attribute).trim();
      const value = asString(r.value).trim();
      if (!entityName || !attribute || !value) continue;
      const ent = this.store.findEntityByName(novel.id, entityName);
      let replaces = null as null | { id: Id; value: string };
      if (ent) {
        const cur = factsAt(facts, chapter.idx, order, ent.id).filter(
          (f) => f.attribute === attribute,
        );
        if (cur.some((f) => f.value === value)) continue; // 没变化
        const hint = asString(r.replaces).trim();
        const hit = cur.find((f) => hint && f.value === hint) ?? cur[cur.length - 1];
        if (hit) replaces = { id: hit.id, value: hit.value };
      }
      items.push({
        kind: 'fact_set',
        payload: {
          entityId: ent?.id ?? null,
          entityName,
          attribute,
          value,
          secret: asBool(r.secret),
          replacesFactId: replaces?.id ?? null,
          oldValue: replaces?.value ?? null,
        },
      });
    }

    for (const x of asArray(j.threadsPlanted)) {
      const r = asRecord(x);
      const title = asString(r.title).trim();
      if (!title) continue;
      const kind = asString(r.kind) as ThreadKind;
      items.push({
        kind: 'thread_add',
        payload: {
          title,
          description: asString(r.description),
          kind: THREAD_KINDS.includes(kind) ? kind : 'foreshadow',
        },
      });
    }
    const threadById = new Map(openThreads.map((t) => [t.id, t]));
    for (const [key, kind] of [
      ['threadsAdvanced', 'thread_note'],
      ['threadsResolved', 'thread_resolve'],
    ] as const) {
      for (const x of asArray(j[key])) {
        const r = asRecord(x);
        const th = threadById.get(asString(r.id));
        if (!th) continue;
        items.push({ kind, payload: { threadId: th.id, title: th.title, note: asString(r.note) } });
      }
    }

    return this.store.transaction(() => {
      this.store.clearPendingProposals(chapter.id);
      return this.store.addProposals(novel.id, chapter.id, items);
    });
  }

  listProposals(params: { novelId: Id; status?: Proposal['status']; chapterId?: Id }): Proposal[] {
    return this.store.listProposals(params.novelId, params.status, params.chapterId);
  }

  /** 接受或拒绝一条变更。接受时可以带上作者改过的内容。 */
  resolveProposal(params: { id: Id; action: 'accept' | 'reject'; payload?: unknown }): Proposal {
    const p = this.store.getProposal(params.id);
    if (p.status !== 'pending') throw new UserError('这条变更已经处理过了。');
    if (params.action === 'reject') return this.store.setProposal(p.id, { status: 'rejected' });
    const payload = {
      ...(p.payload as object),
      ...(params.payload && typeof params.payload === 'object' ? params.payload : {}),
    };
    const chapter = this.store.getChapter(p.chapterId);
    return this.store.transaction(() => {
      switch (p.kind) {
        case 'chapter_summary': {
          const pl = payload as ProposalPayloads['chapter_summary'];
          this.store.updateChapter(chapter.id, { summary: pl.summary });
          break;
        }
        case 'fact_set': {
          const pl = payload as ProposalPayloads['fact_set'];
          const ent = pl.entityId
            ? this.store.entities.get(pl.entityId)
            : this.store.findEntityByName(p.novelId, pl.entityName);
          if (!ent) throw new UserError(`“${pl.entityName}”还不在设定集里，请先确认新条目。`);
          this.store.createFact(p.novelId, {
            entityId: ent.id,
            attribute: pl.attribute,
            value: pl.value,
            secret: pl.secret,
            afterChapterId: chapter.id,
            source: 'ai',
            note: `第 ${chapter.idx} 章定稿回写`,
          });
          if (pl.replacesFactId && this.store.facts.get(pl.replacesFactId))
            this.store.updateFact(pl.replacesFactId, { untilChapterId: chapter.id });
          break;
        }
        case 'entity_add': {
          const pl = payload as ProposalPayloads['entity_add'];
          const e =
            this.store.findEntityByName(p.novelId, pl.name) ??
            this.store.createEntity(p.novelId, {
              kind: pl.kind,
              name: pl.name,
              summary: pl.summary,
            });
          // 同一批里引用这个名字的状态变更，补上条目 ID。
          for (const q of this.store.listProposals(p.novelId, 'pending', p.chapterId)) {
            if (q.kind === 'fact_set' && !q.payload.entityId && q.payload.entityName === pl.name) {
              this.store.setProposal(q.id, { payload: { ...q.payload, entityId: e.id } });
            }
          }
          break;
        }
        case 'thread_add': {
          const pl = payload as ProposalPayloads['thread_add'];
          this.store.createThread(p.novelId, {
            title: pl.title,
            description: pl.description,
            kind: pl.kind,
            status: 'open',
            plantChapterId: chapter.id,
          });
          break;
        }
        case 'thread_note': {
          const pl = payload as ProposalPayloads['thread_note'];
          const th = this.store.getThread(pl.threadId);
          const line = `第 ${chapter.idx} 章：${pl.note}`;
          this.store.updateThread(th.id, {
            notes: th.notes ? `${th.notes}\n${line}` : line,
            ...(th.status === 'planned'
              ? { status: 'open' as const, plantChapterId: th.plantChapterId ?? chapter.id }
              : {}),
          });
          break;
        }
        case 'thread_resolve': {
          const pl = payload as ProposalPayloads['thread_resolve'];
          const th = this.store.getThread(pl.threadId);
          const line = `第 ${chapter.idx} 章回收：${pl.note}`;
          this.store.updateThread(th.id, {
            status: 'resolved',
            resolvedChapterId: chapter.id,
            notes: th.notes ? `${th.notes}\n${line}` : line,
          });
          break;
        }
      }
      return this.store.setProposal(p.id, { status: 'accepted', payload });
    });
  }

  // ───────────────────────── 策划 ─────────────────────────

  async suggestPremises(params: { idea: string; count?: number; requestId?: string }) {
    const res = await this.call(
      'planner',
      {
        messages: premiseMessages(params.idea, params.count ?? 3),
        json: true,
        temperature: 0.9,
        maxTokens: 2000,
      },
      { requestId: params.requestId },
    );
    return asArray(asRecord(extractJson(res.text)).options).map((x) => {
      const r = asRecord(x);
      return {
        logline: asString(r.logline),
        genre: asString(r.genre),
        tone: asString(r.tone),
        hook: asString(r.hook),
      };
    });
  }

  async buildStyleGuide(params: {
    novelId: Id;
    requestId?: string;
  }): Promise<{ styleGuide: string }> {
    const novel = this.store.getNovel(params.novelId);
    const samples = novel.styleSamples.filter((s) => s.text.trim());
    if (!samples.length) throw new UserError('请先贴几段喜欢的文字作为文风样本。');
    const res = await this.call(
      'planner',
      { messages: styleGuideMessages(samples), json: true, temperature: 0.4, maxTokens: 1500 },
      { requestId: params.requestId, novelId: novel.id },
    );
    const styleGuide = asString(asRecord(extractJson(res.text)).styleGuide).trim();
    if (!styleGuide) throw new UserError('模型没有给出文风说明，可以再试一次。');
    return { styleGuide };
  }

  async styleTrial(params: {
    novelId: Id;
    brief?: string;
    requestId?: string;
  }): Promise<{ text: string; issues: Issue[] }> {
    const novel = this.store.getNovel(params.novelId);
    const res = await this.call(
      'writer',
      { messages: styleTrialMessages(novel, params.brief ?? ''), maxTokens: 800 },
      { requestId: params.requestId, novelId: novel.id },
    );
    return {
      text: res.text,
      issues: detectAiFlavor(res.text, {
        extraPhrases: novel.settings.extraPhrases,
        allowPhrases: novel.settings.allowPhrases,
        styleSamples: novel.styleSamples.map((s) => s.text),
      }),
    };
  }

  private ruleTexts(novelId: Id) {
    return this.store.listRules(novelId).map((r) => r.text);
  }

  async suggestArcs(params: { novelId: Id; count?: number; requestId?: string }) {
    const novel = this.store.getNovel(params.novelId);
    const res = await this.call(
      'planner',
      {
        messages: arcsMessages(
          novel,
          this.store.listEntities(novel.id),
          this.ruleTexts(novel.id),
          params.count ?? 3,
        ),
        json: true,
        temperature: 0.8,
        maxTokens: 2500,
      },
      { requestId: params.requestId, novelId: novel.id },
    );
    return asArray(asRecord(extractJson(res.text)).arcs).map((x) => {
      const r = asRecord(x);
      return { title: asString(r.title), goal: asString(r.goal), summary: asString(r.summary) };
    });
  }

  async suggestChapters(params: {
    novelId: Id;
    arcId?: Id | null;
    count?: number;
    requestId?: string;
  }) {
    const novel = this.store.getNovel(params.novelId);
    const arc = params.arcId
      ? (this.store.listArcs(novel.id).find((a) => a.id === params.arcId) ?? null)
      : null;
    const previous = this.store
      .listChapters(novel.id)
      .slice(-8)
      .map((c) => `第 ${c.idx} 章《${c.title}》：${c.summary || c.goal}`)
      .join('\n');
    const res = await this.call(
      'planner',
      {
        messages: chaptersMessages({
          novel,
          entities: this.store.listEntities(novel.id),
          rules: this.ruleTexts(novel.id),
          arc,
          previous,
          count: params.count ?? 5,
        }),
        json: true,
        temperature: 0.8,
        maxTokens: 3000,
      },
      { requestId: params.requestId, novelId: novel.id },
    );
    return asArray(asRecord(extractJson(res.text)).chapters).map((x) => {
      const r = asRecord(x);
      return { title: asString(r.title), goal: asString(r.goal), beats: asStringList(r.beats) };
    });
  }

  async suggestScenes(params: { chapterId: Id; requestId?: string }) {
    const chapter = this.store.getChapter(params.chapterId);
    const novel = this.store.getNovel(chapter.novelId);
    const prev = this.store
      .listChapters(novel.id)
      .filter((c) => c.idx < chapter.idx)
      .pop();
    const entities = this.store.listEntities(novel.id);
    const res = await this.call(
      'planner',
      {
        messages: scenesMessages({
          novel,
          entities,
          chapter,
          previousSummary: prev?.summary ?? '',
          defaultWords: novel.settings.sceneTargetWords,
        }),
        json: true,
        temperature: 0.7,
        maxTokens: 3000,
      },
      { requestId: params.requestId, novelId: novel.id },
    );
    const idOf = (name: string) =>
      name.trim() ? (this.store.findEntityByName(novel.id, name)?.id ?? null) : null;
    return asArray(asRecord(extractJson(res.text)).scenes).map((x) => {
      const r = asRecord(x);
      const castNames = asStringList(r.cast);
      return {
        title: asString(r.title),
        povName: asString(r.pov),
        povId: idOf(asString(r.pov)),
        locationName: asString(r.location),
        locationId: idOf(asString(r.location)),
        timeNote: asString(r.time),
        goal: asString(r.goal),
        conflict: asString(r.conflict),
        outcome: asString(r.outcome),
        mustInclude: asStringList(r.mustInclude),
        mustAvoid: asStringList(r.mustAvoid),
        castNames,
        castIds: castNames.map(idOf).filter((v): v is Id => !!v),
        targetWords:
          Number(r.targetWords) > 0
            ? Math.round(Number(r.targetWords))
            : novel.settings.sceneTargetWords,
      };
    });
  }
}
