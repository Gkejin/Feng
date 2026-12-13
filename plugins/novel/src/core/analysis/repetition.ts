/**
 * 重复检测：跨章复读、照抄文风样本、最近几章反复用的说法。
 * 用字符 n-gram，不依赖分词，中文效果够用。
 */
import { normalizeForMatch } from '../text.ts';

/** 找出 a 与 b 中长度 ≥ minLen 的公共片段（去掉标点后比较），按在 a 中的位置返回。 */
export function commonRuns(
  a: string,
  b: string,
  minLen: number,
): { text: string; start: number; end: number }[] {
  if (!a || !b) return [];
  // a 的规范化字符及其原始下标
  const chars: { c: string; i: number }[] = [];
  const norm = (s: string) => normalizeForMatch(s);
  for (let i = 0; i < a.length; i += 1) {
    const c = a[i]!;
    if (norm(c)) chars.push({ c, i });
  }
  const na = chars.map((x) => x.c).join('');
  const nb = norm(b);
  if (na.length < minLen || nb.length < minLen) return [];
  const grams = new Set<string>();
  for (let i = 0; i + minLen <= nb.length; i += 1) grams.add(nb.slice(i, i + minLen));
  const runs: { from: number; to: number }[] = [];
  let i = 0;
  while (i + minLen <= na.length) {
    if (grams.has(na.slice(i, i + minLen))) {
      let to = i + minLen;
      while (to < na.length && nb.includes(na.slice(i, to + 1))) to += 1;
      runs.push({ from: i, to });
      i = to;
    } else i += 1;
  }
  return runs.map(({ from, to }) => {
    const start = chars[from]!.i;
    const end = chars[to - 1]!.i + 1;
    return { text: a.slice(start, end), start, end };
  });
}

/**
 * 最近几章里反复出现的片段（在至少 minTexts 篇里都出现过），作为“本场避免”。
 * 片段长度 len 个规范化字符，返回出现篇数最多的前 max 个，互相不重叠。
 */
export function recurringPhrases(
  texts: string[],
  opts: { len?: number; minTexts?: number; max?: number; exclude?: string[] } = {},
): string[] {
  const len = opts.len ?? 6;
  // 人名、地名等专有名词每章都会出现，不算重复。
  const exclude = (opts.exclude ?? [])
    .map((e) => normalizeForMatch(e))
    .filter((e) => e.length >= 2);
  const minTexts = opts.minTexts ?? 2;
  const max = opts.max ?? 8;
  const counts = new Map<string, number>();
  for (const t of texts) {
    const n = normalizeForMatch(t);
    const seen = new Set<string>();
    for (let i = 0; i + len <= n.length; i += 1) seen.add(n.slice(i, i + len));
    for (const g of seen) counts.set(g, (counts.get(g) ?? 0) + 1);
  }
  const ranked = [...counts.entries()]
    .filter(([g, c]) => c >= minTexts && !/^[\d\sA-Za-z]+$/u.test(g))
    .filter(([g]) => !exclude.some((e) => g.includes(e) || e.includes(g)))
    .sort((x, y) => y[1] - x[1] || x[0].localeCompare(y[0]));
  const out: string[] = [];
  for (const [g] of ranked) {
    if (out.some((o) => o.includes(g.slice(0, 4)) || g.includes(o.slice(0, 4)))) continue;
    out.push(g);
    if (out.length >= max) break;
  }
  return out;
}
