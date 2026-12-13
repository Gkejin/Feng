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
