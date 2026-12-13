import type { Pricing } from '../core/types.ts';
import type { Usage } from './types.ts';

/** 按每百万 token 价格算一次调用的花费。没配价格返回 null。 */
export function costOf(
  usage: Pick<Usage, 'inputTokens' | 'outputTokens' | 'cachedTokens'>,
  pricing: Pricing | null,
): number | null {
  if (!pricing) return null;
  const cached = Math.min(usage.cachedTokens, usage.inputTokens);
  const fresh = usage.inputTokens - cached;
  const cost =
    (fresh * pricing.input + cached * pricing.cachedInput + usage.outputTokens * pricing.output) /
    1_000_000;
  return Math.round(cost * 1e6) / 1e6;
}
