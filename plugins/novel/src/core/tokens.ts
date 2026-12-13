/**
 * token 估算。
 *
 * 不同服务商的分词器差别很大，这里只求“保守且稳定”：中日韩字符每字按 1 token，
 * 其他可见字符每 3.5 个按 1 token。真实用量回来后用 calibrateRatio 修正系数。
 */

const CJK = /[\u3000-\u303f\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\uff00-\uffef]/u;

export function rawTokenEstimate(text: string): number {
  if (!text) return 0;
  let cjk = 0;
  let other = 0;
  for (const ch of text) {
    if (CJK.test(ch)) cjk += 1;
    else if (!/\s/u.test(ch)) other += 1;
  }
  return Math.ceil(cjk + other / 3.5);
}

export type TokenEstimator = (text: string) => number;

export function makeEstimator(ratio = 1): TokenEstimator {
  const r = clampRatio(ratio);
  return (text) => Math.ceil(rawTokenEstimate(text) * r);
}

export function clampRatio(ratio: number): number {
  if (!Number.isFinite(ratio) || ratio <= 0) return 1;
  return Math.min(2.5, Math.max(0.3, ratio));
}

/**
 * 用真实用量修正估算系数（指数滑动平均）。
 * @param current 当前系数
 * @param rawEstimate 未乘系数的原始估算
 * @param actual 服务商返回的真实输入 token
 */
export function calibrateRatio(current: number, rawEstimate: number, actual: number): number {
  if (rawEstimate <= 0 || actual <= 0) return clampRatio(current);
  const observed = actual / rawEstimate;
  return clampRatio(clampRatio(current) * 0.7 + observed * 0.3);
}

/** 正文字数：去掉空白后的字符数（中文网文通行算法）。 */
export function countWords(text: string): number {
  let n = 0;
  for (const ch of text) if (!/\s/u.test(ch)) n += 1;
  return n;
}
