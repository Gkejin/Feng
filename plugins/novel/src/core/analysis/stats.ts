import { splitSentences } from '../text.ts';

export interface SentenceStats {
  count: number;
  mean: number;
  /** 变异系数：标准差 / 均值。人写的东西长短句交错，通常在 0.5 以上。 */
  cv: number;
}

export function sentenceStats(text: string): SentenceStats {
  const lens = splitSentences(text).map((s) => s.text.length);
  const count = lens.length;
  if (!count) return { count: 0, mean: 0, cv: 0 };
  const mean = lens.reduce((a, b) => a + b, 0) / count;
  const variance = lens.reduce((a, b) => a + (b - mean) ** 2, 0) / count;
  return { count, mean, cv: mean ? Math.sqrt(variance) / mean : 0 };
}

/** 每千字出现次数。 */
export function per1000(hits: number, textLength: number): number {
  return textLength ? (hits * 1000) / textLength : 0;
}
