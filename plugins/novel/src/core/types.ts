/**
 * 风·笔 的领域类型。这里只有纯数据结构，不依赖 Node、数据库或风的任何 API。
 */

export type Id = string;

// ───────────────────────── 作品 ─────────────────────────

export type PointOfView = 'first' | 'third_limited' | 'third_omniscient';

export interface StyleSample {
  id: Id;
  title: string;
  text: string;
  /** 是否作为文风参照放进执笔上下文（最多取两段）。 */
  useInContext: boolean;
}

export interface NovelSettings {
  /** 场景默认目标字数。 */
  sceneTargetWords: number;
  /** 执笔上下文预算（估算 token）。 */
  contextBudget: number;
  /** 作品自定义的套话（追加到内置词表）。 */
  extraPhrases: string[];
  /** 白名单：出现在这里的说法不再标为套话。 */
  allowPhrases: string[];
}

export interface Novel {
  id: Id;
  title: string;
  /** 一句话故事：谁、想要什么、被什么挡住、代价是什么。 */
  logline: string;
  genre: string;
  targetWords: number;
  audience: string;
  tone: string;
  pov: PointOfView;
  tense: string;
  comps: string[];
  /** 文风说明（作者确认过的版本）。 */
  styleGuide: string;
  styleSamples: StyleSample[];
  settings: NovelSettings;
  createdAt: string;
  updatedAt: string;
  /** 删到「最近删除」的时刻；没删是 null 或没有这一项（老存档）。 */
  trashedAt?: string | null;
}

// ───────────────────────── 设定集 ─────────────────────────

export type EntityKind = 'character' | 'location' | 'faction' | 'item' | 'concept';
export type Importance = 'core' | 'major' | 'minor';

export interface Entity {
  id: Id;
  novelId: Id;
  kind: EntityKind;
  name: string;
  aliases: string[];
  /** 短介绍，进上下文用，建议 100 字内。 */
  summary: string;
  /** 详细设定，只给人看，不进上下文。 */
  detail: string;
  /** 说话方式与样例台词（人物专用）。 */
  voice: string;
  importance: Importance;
  createdAt: string;
  updatedAt: string;
}

export interface Rule {
  id: Id;
  novelId: Id;
  text: string;
  /** 硬规则每次生成都会带上；软规则预算紧张时可被删掉。 */
  hard: boolean;
  sortOrder: number;
}

/**
 * 状态账本里的一条事实。
 *
 * 有效期用“在哪一章之后”表示，引用章节 ID 而不是序号，所以插入、调换章节不会把账本弄乱：
 * - afterChapterId：在这一章结束后开始成立；null 表示开书即成立。
 * - untilChapterId：在这一章结束后不再成立；null 表示一直成立。
 * 写第 N 章时可见 ⇔ (after 为空 或 after 的序号 < N) 且 (until 为空 或 until 的序号 ≥ N)。
 */
export interface Fact {
  id: Id;
  novelId: Id;
  entityId: Id;
  attribute: string;
  value: string;
  afterChapterId: Id | null;
  untilChapterId: Id | null;
  /** 秘密：执笔者知道，读者尚不知道。 */
  secret: boolean;
  /** 在这一章结束后，秘密对读者公开。 */
  revealAfterChapterId: Id | null;
  source: 'user' | 'ai';
  note: string;
  createdAt: string;
}

export type ThreadKind = 'foreshadow' | 'mystery' | 'promise' | 'subplot';
export type ThreadStatus = 'planned' | 'open' | 'resolved' | 'dropped';

/** 伏笔、悬念、承诺、支线。 */
export interface PlotThread {
  id: Id;
  novelId: Id;
  title: string;
  description: string;
  kind: ThreadKind;
  /** 计划或实际埋下的章节。 */
  plantChapterId: Id | null;
  /** 计划回收的章节。 */
  payoffChapterId: Id | null;
  resolvedChapterId: Id | null;
  status: ThreadStatus;
  notes: string;
  createdAt: string;
  updatedAt: string;
}

// ───────────────────────── 大纲与正文 ─────────────────────────

export interface Arc {
  id: Id;
  novelId: Id;
  idx: number;
  title: string;
  /** 本卷的核心冲突与结局走向。 */
  goal: string;
  summary: string;
}

export type ChapterStatus = 'planned' | 'drafting' | 'final';

export interface Chapter {
  id: Id;
  novelId: Id;
  arcId: Id | null;
  /** 全书序号，从 1 开始，连续。 */
  idx: number;
  title: string;
  goal: string;
  beats: string;
  status: ChapterStatus;
  /** 定稿摘要，由记录员生成、作者确认。 */
  summary: string;
  wordCount: number;
  updatedAt: string;
}

export type SceneStatus = 'card' | 'draft' | 'final';

export interface Scene {
  id: Id;
  novelId: Id;
  chapterId: Id;
  /** 章内序号，从 1 开始。 */
  idx: number;
  title: string;
  povId: Id | null;
  locationId: Id | null;
  timeNote: string;
  goal: string;
  conflict: string;
  /** 结果：写到哪里收住。 */
  outcome: string;
  mustInclude: string[];
  mustAvoid: string[];
  castIds: Id[];
  threadIds: Id[];
  targetWords: number;
  text: string;
  status: SceneStatus;
  updatedAt: string;
}

export type VersionOrigin = 'ai' | 'partial' | 'user' | 'revise' | 'restore';

export interface SceneVersion {
  id: Id;
  sceneId: Id;
  text: string;
  origin: VersionOrigin;
  createdAt: string;
}

// ───────────────────────── 待确认变更 ─────────────────────────

export type ProposalKind =
  'chapter_summary' | 'fact_set' | 'entity_add' | 'thread_add' | 'thread_note' | 'thread_resolve';

export interface ProposalPayloads {
  chapter_summary: { summary: string };
  fact_set: {
    entityId: Id | null;
    entityName: string;
    attribute: string;
    value: string;
    secret: boolean;
    replacesFactId: Id | null;
    oldValue: string | null;
  };
  entity_add: { kind: EntityKind; name: string; summary: string };
  thread_add: { title: string; description: string; kind: ThreadKind };
  thread_note: { threadId: Id; title: string; note: string };
  thread_resolve: { threadId: Id; title: string; note: string };
}

export type ProposalStatus = 'pending' | 'accepted' | 'rejected';

export type Proposal = {
  [K in ProposalKind]: {
    id: Id;
    novelId: Id;
    chapterId: Id;
    kind: K;
    payload: ProposalPayloads[K];
    status: ProposalStatus;
    createdAt: string;
  };
}[ProposalKind];

// ───────────────────────── 模型 ─────────────────────────

export type Role = 'writer' | 'planner' | 'extractor' | 'checker' | 'reviser';
export const ROLES: readonly Role[] = ['writer', 'planner', 'extractor', 'checker', 'reviser'];

export interface Pricing {
  /** 每百万 token 价格。 */
  input: number;
  cachedInput: number;
  output: number;
  currency: string;
}

export interface LlmProfile {
  id: Id;
  name: string;
  /** 风「模型服务」里那一项服务的编号；地址和密钥都在风那边，插件这里不存。 */
  serviceId: string;
  model: string;
  temperature: number;
  topP: number | null;
  /** 默认输出上限；执笔时会按目标字数另算。 */
  maxTokens: number;
  /** 是否请求 response_format: json_object（只对 OpenAI 兼容服务有用）。 */
  jsonMode: boolean;
  /**
   * 经风本体代发时一次最多写多少字。本体代发不能流式、单次有时限，
   * 长场景按这个字数分几段接着写；能直连的免密服务不分段。
   */
  segmentWords: number;
  pricing: Pricing | null;
  /** token 估算校准系数，由真实用量自动修正。 */
  tokenRatio: number;
  extraBody: Record<string, unknown>;
  createdAt: string;
  updatedAt: string;
}

export type RoleAssignment = Partial<Record<Role, Id>>;

export interface DailyBudget {
  amount: number;
  currency: string;
}

// ───────────────────────── 上下文 ─────────────────────────

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

export type SectionId =
  | 'rules'
  | 'style'
  | 'world'
  | 'synopsis'
  | 'history'
  | 'cast'
  | 'entities'
  | 'threads'
  | 'avoid'
  | 'previous'
  | 'scene'
  | 'task';

export interface ContextItemReport {
  key: string;
  section: SectionId;
  label: string;
  tokens: number;
  required: boolean;
  pinned: boolean;
  dropped: boolean;
  shrunk: boolean;
}

export interface ContextReport {
  budget: number;
  totalTokens: number;
  items: ContextItemReport[];
  warnings: string[];
}

export interface ContextOverrides {
  /** 一定要带上的条目 key。 */
  pinned: string[];
  /** 一定不带的条目 key（必带条目不受影响）。 */
  excluded: string[];
}

// ───────────────────────── 检查 ─────────────────────────

export type IssueCategory =
  | 'cliche'
  | 'template'
  | 'density'
  | 'emotion_telling'
  | 'ending'
  | 'monotone'
  | 'repetition'
  | 'copy'
  | 'dead_character'
  | 'off_cast'
  | 'unknown_term'
  | 'word_count'
  | 'missing_info'
  | 'reveal'
  | 'contradiction'
  | 'rule'
  | 'timeline'
  | 'character'
  | 'pov'
  | 'pacing'
  | 'other';

export type Severity = 'info' | 'warn' | 'error';

export interface Issue {
  id: string;
  source: 'local' | 'model';
  category: IssueCategory;
  severity: Severity;
  message: string;
  /** 正文原句。 */
  quote?: string;
  start?: number;
  end?: number;
  suggestion?: string;
  /** 引用能否在正文中找到。 */
  located: boolean;
}

// ───────────────────────── 用量 ─────────────────────────

export interface GenerationRecord {
  id: Id;
  novelId: Id | null;
  sceneId: Id | null;
  role: Role;
  profileId: Id | null;
  model: string;
  inputTokens: number;
  outputTokens: number;
  cachedTokens: number;
  cost: number | null;
  currency: string | null;
  estimated: boolean;
  durationMs: number;
  status: 'ok' | 'aborted' | 'error';
  error: string | null;
  contextReport: ContextReport | null;
  createdAt: string;
}

// ───────────────────────── 界面和后台之间的数据 ─────────────────────────
// 界面只引这一个文件的类型（它不引别的文件），所以这些放在这里。

export type ModelServiceType = 'anthropic' | 'openai-compatible';

/** 界面和 service 看到的服务信息：没有密钥，也不带密钥编号。 */
export interface ModelServiceInfo {
  id: string;
  name: string;
  type: ModelServiceType;
  /** 只给免密直连用；带密钥的服务由本体按设置里的地址发，插件给的地址不算数。 */
  baseUrl: string;
  models: string[];
  enabled: boolean;
  /** 没有密钥的服务（本机、局域网）。 */
  keyless: boolean;
  /** 风报告的密钥状态：set / unconfigured / optional / unknown 等。 */
  keyState: string;
}

export type NovelEvent =
  | { type: 'delta'; requestId: string; sceneId: Id | null; text: string }
  | { type: 'saved'; requestId: string; sceneId: Id; length: number }
  | { type: 'segment'; requestId: string; sceneId: Id; index: number; total: number }
  | { type: 'done'; requestId: string }
  | { type: 'error'; requestId: string; message: string };

export interface ProfileView extends LlmProfile {
  /** 风里这项服务叫什么；找不到为 null。 */
  serviceName: string | null;
  /** 现在能不能用；不能用时 problem 写明原因。 */
  available: boolean;
  problem: string | null;
  /** 经风本体代发（不能流式，长场景分段写）。 */
  viaHost: boolean;
}

/** 给界面看的服务清单：不含密钥和密钥编号。 */
export type ServiceView = Omit<ModelServiceInfo, 'baseUrl'>;

export interface GenerateResult {
  status: 'ok' | 'aborted';
  text: string;
  issues: Issue[];
  report: ContextReport;
  cost: number | null;
  currency: string | null;
  inputTokens: number;
  outputTokens: number;
  finishReason: string | null;
}

export interface Replacement {
  start: number;
  end: number;
  original: string;
  replacement: string;
}
