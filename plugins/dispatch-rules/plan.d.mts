export interface SkippedRuleEntry {
  /** 条目的 id；没有 id 时用「分类[序号]」这样的编号。 */
  id: string;
  /** 跳过原因，中文。 */
  reason: string;
}

export interface TaskTagRule {
  id: string;
  name: string;
  keywords: string[];
  note: string;
}

export interface DispatchMemberRule {
  memberId: string;
  /** 主力或辅助蜂群；没写时 claude、codex、antigravity 为 main，其余为 swarm。 */
  tier: 'main' | 'swarm';
  enabled: boolean;
  strengths: string;
  tags: string[];
  maxConcurrent: number;
  /** 主力能否给自己开同厂商模型的子会话，默认 false；蜂群成员忽略这项，恒为 false。 */
  allowSameVendorSubSessions: boolean;
  defaultModel: string | null;
  defaultEffort: string | null;
  keepSession: boolean;
  /** 成员注册表不允许换模型时为 false；此时本次指定和路由规则都不加模型与强度。 */
  modelSelectable: boolean;
}

export interface AssignmentRule {
  id: string;
  when: { tags: string[] };
  prefer: string[];
  exclusive: boolean;
  enabled: boolean;
}

export interface ProposalRule {
  id: string;
  when: { tags: string[] };
  /** 只保留主力成员编号，按原顺序去重。 */
  drafters: string[];
  /** 主力成员编号；无效时退回主会话，再退回第一个 drafters。 */
  integrator: string;
  enabled: boolean;
}

export interface ModelRouteRule {
  id: string;
  when: { memberId: string | null; tags: string[] };
  model: string;
  effort: string | null;
  fallbacks: string[];
  enabled: boolean;
}

export interface DispatchLimits {
  cardMaxChars: number;
  stepLimit: number;
  defaultMinutes: number;
  maxMinutes: number;
  totalMaxConcurrent: number;
}

export interface NormalizedRules {
  version: 1;
  taskTags: TaskTagRule[];
  members: DispatchMemberRule[];
  assignmentRules: AssignmentRule[];
  proposalRules: ProposalRule[];
  modelRoutes: ModelRouteRule[];
  limits: DispatchLimits;
  /** 没有规则命中时用的成员先后；缺省时取启用成员的归一化顺序。 */
  defaultMemberOrder: string[];
  /** 主会话成员编号；只认成员列表里的编号或 'butler'（风的管家），填错退回 'butler'。 */
  mainSession: string;
  skipped: SkippedRuleEntry[];
}

export interface DispatchRequest {
  text?: string;
  /** 打标签只看这段（任务自己写的标题、目标、步骤、补充）；没给就看 text。 */
  tagText?: string;
  /** 任务卡里的步骤；步骤数取数组长度。 */
  steps?: readonly string[];
  /** 任务卡预计分钟数；没给时取规则里的 defaultMinutes。 */
  estimateMinutes?: number;
  tags?: readonly string[];
  memberId?: string;
  model?: string;
  effort?: string;
  /** 成员编号 → 是否在岗；false 的成员不参与本次选择。 */
  duty?: Readonly<Record<string, boolean>>;
  /** 成员编号 → 设置页里的并发上限；没有才用规则里的备用值。 */
  capacities?: Readonly<Record<string, number>>;
}

export type ModelSource = 'request' | 'route' | 'member' | 'none';

export interface DispatchPlan {
  /** proposal 为多家出稿后整合；single 为普通派活。 */
  mode: 'single' | 'proposal';
  memberId: string | null;
  /** 仅 proposal 模式返回可用出稿成员。 */
  drafters?: string[];
  /** 仅 proposal 模式返回最终负责整合的成员。 */
  integrator?: string;
  model: string | null;
  effort: string | null;
  tags: string[];
  queued: boolean;
  ruleId: string | null;
  routeId: string | null;
  modelSource: ModelSource;
  /** 命中的路由规则里的备用模型，按原顺序返回；没有命中时为 []。 */
  fallbacks: string[];
  reasons: string[];
}

export interface DispatchPreflight {
  readonly ok: boolean;
  readonly problems: string[];
  readonly blockers: string[];
  readonly plan: DispatchPlan;
}

export declare function preflightDispatch(
  rules: unknown,
  request?: DispatchRequest | null,
  running?: Record<string, unknown> | null,
): DispatchPreflight;

/** 校验设置数据的六块内容并补默认值；版本固定为 1。 */
export declare function normalizeRules(data: unknown): NormalizedRules;

/** 按标签、派活规则、在跑数算派活方案，并给出每步的中文理由。 */
export declare function planDispatch(
  rules: unknown,
  request?: DispatchRequest | null,
  running?: Record<string, unknown> | null,
): DispatchPlan;
