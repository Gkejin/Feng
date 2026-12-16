/**
 * 思考程度：每个成员可选八档，默认自动。
 * 自动＝请求里不带任何思考参数，跟模型那一头走；none＝关思考；
 * 其余按档发，模型没有这一档时按最接近的有的那档发，一样近取低一档。
 */

/** 八档：auto 是默认，不发给模型；none 对应关思考；其余是具体思考档。 */
export const THINKING_LEVELS = [
  'auto',
  'none',
  'minimal',
  'low',
  'medium',
  'high',
  'xhigh',
  'max',
] as const;
export type ThinkingLevel = (typeof THINKING_LEVELS)[number];

/**
 * 八档在界面上的名字，一处定义：设置页「思考程度」、分工规则里按任务定的思考程度都用它。
 * 成员不支持某一档时怎么换（memberThinkingValue）是后端的事，界面只写所选这一档的名字。
 */
export const THINKING_LEVEL_LABELS: Readonly<Record<ThinkingLevel, string>> = Object.freeze({
  auto: '自动',
  none: '不思考',
  minimal: '最少',
  low: '少',
  medium: '中',
  high: '多',
  xhigh: '很多',
  max: '最多',
});

/** 真正发给模型的思考档（不含 auto；none 单独发关思考 off）。 */
export const MODEL_THINKING_LEVELS = ['minimal', 'low', 'medium', 'high', 'xhigh', 'max'] as const;
export type ModelThinkingLevel = (typeof MODEL_THINKING_LEVELS)[number];

/** 默认档：自动，不发思考参数。 */
export const DEFAULT_THINKING_LEVEL: ThinkingLevel = 'auto';

/** 派活把路线的 effort 经这个环境变量交给风命令行；没给就用设置里的档。 */
export const FENG_THINKING_LEVEL_ENV = 'FENG_THINKING_LEVEL';

export function isThinkingLevel(value: unknown): value is ThinkingLevel {
  return typeof value === 'string' && (THINKING_LEVELS as readonly string[]).includes(value);
}

/** 把任意文字收成八档：认不出（含空串）按自动。 */
export function normalizeThinkingLevel(value: unknown): ThinkingLevel {
  if (typeof value !== 'string') return 'auto';
  const text = value.trim().toLowerCase();
  return isThinkingLevel(text) ? text : 'auto';
}

/**
 * 路线的 effort 收成八档：空串保持空（表示没设），其余认不出按自动。
 * 派活记录和启动配置都经它，旧自由文字不会带着怪值一路传下去。
 */
export function normalizeEffort(value: unknown): ThinkingLevel | '' {
  if (typeof value !== 'string' || value.trim() === '') return '';
  return normalizeThinkingLevel(value);
}

/**
 * 挑最接近的档：给定所选档和模型支持的档，返回要发的档。
 * - auto：返回 undefined，不发任何思考参数。
 * - none：模型能关就返回 'off'；关不掉就取它支持的最低档；一个档都不支持也返回 undefined。
 * - 具体档：模型支持就发它；不支持按档位距离取最近的，一样近取低一档。
 */
export function closestThinkingLevel(
  chosen: ThinkingLevel,
  supported: readonly ModelThinkingLevel[],
  options: { readonly canDisableThinking?: boolean } = {},
): 'off' | ModelThinkingLevel | undefined {
  if (chosen === 'auto') return undefined;
  const available = MODEL_THINKING_LEVELS.filter((level) => supported.includes(level));
  if (chosen === 'none') {
    if (options.canDisableThinking !== false) return 'off';
    return available[0];
  }
  const chosenRank = MODEL_THINKING_LEVELS.indexOf(chosen);
  if (available.includes(chosen)) return chosen;
  if (available.length === 0) return undefined;
  let best = available[0]!;
  let bestDistance = Math.abs(MODEL_THINKING_LEVELS.indexOf(best) - chosenRank);
  for (const level of available.slice(1)) {
    const distance = Math.abs(MODEL_THINKING_LEVELS.indexOf(level) - chosenRank);
    // 一样近取低一档：available 按低到高排，只有更近才换，距离相同保留先出现的低档。
    if (distance < bestDistance) {
      best = level;
      bestDistance = distance;
    }
  }
  return best;
}

/**
 * 成员自己的思考档怎么设：派活和设置里选的是八档，外部命令行成员各认各的几档，
 * 由成员登记时写明，成员注册表照它把八档换成成员认的值（memberThinkingValue）。
 */
export interface MemberThinkingSpec {
  /**
   * 成员那边的配置项名：走 ACP 会话配置的写会话配置项编号（Claude 是 effort，Antigravity 是 thought_level），
   * 走启动参数的写启动参数选项名（Codex 是 effort，拼成 model_reasoning_effort）。
   */
  readonly key: string;
  /** 成员认的档，用八档里的名字写；成员没有的档按最接近的发，一样近取低一档。 */
  readonly levels: readonly ModelThinkingLevel[];
  /** 关思考时发的值；不写就是关不掉，选「不思考」时发成员最低的那档。 */
  readonly offValue?: string;
}

/**
 * 成员自己从启动环境读思考档（风：派活经 FENG_THINKING_LEVEL 交过去，原样认八档）：
 * 成员登记里 thinking 写这个，注册表不另发思考配置，也不算不支持。
 */
export const MEMBER_THINKING_NATIVE = 'native';

/**
 * 把八档换成某个成员认的值：自动回 undefined（不发，跟成员自己的默认走）；
 * 不思考：成员能关就发 offValue，关不掉发最低档；其余按最接近的档发。成员一档都没写也回 undefined。
 */
export function memberThinkingValue(chosen: unknown, spec: MemberThinkingSpec): string | undefined {
  const sent = closestThinkingLevel(normalizeThinkingLevel(chosen), spec.levels, {
    canDisableThinking: typeof spec.offValue === 'string' && spec.offValue !== '',
  });
  if (sent === undefined) return undefined;
  return sent === 'off' ? spec.offValue : sent;
}
