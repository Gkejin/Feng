/**
 * 本地“AI 味”检测。不调模型、不花钱，生成完立刻跑。
 * 每条问题都带原文位置，界面里可以直接高亮、批量交给改写员。
 */
import { splitParagraphs, splitSentences } from '../text.ts';
import type { Issue, IssueCategory, Severity } from '../types.ts';
import { CLICHE_RULES, DENSITY_PER_1000, DENSITY_WORDS, TEMPLATE_PER_1000 } from './phrases.ts';
import { commonRuns } from './repetition.ts';
import { per1000, sentenceStats } from './stats.ts';

export interface AiFlavorOptions {
  /** 作品追加的套话（按字面匹配）。 */
  extraPhrases?: string[];
  /** 白名单：命中的片段包含这些说法时不报。 */
  allowPhrases?: string[];
  /** 最近几章正文，用于跨章复读检测。 */
  recentTexts?: string[];
  /** 文风样本，用于照抄检测。 */
  styleSamples?: string[];
  /** 跨章复读的最短长度。 */
  repeatMinLen?: number;
  /** 照抄样本的最短长度。 */
  copyMinLen?: number;
}

let counter = 0;
function issue(
  category: IssueCategory,
  severity: Severity,
  message: string,
  span?: { text: string; start: number; end: number },
  suggestion?: string,
): Issue {
  counter += 1;
  const base: Issue = {
    id: `local-${category}-${span ? span.start : 'all'}-${counter}`,
    source: 'local',
    category,
    severity,
    message,
    located: !!span,
  };
  if (span) Object.assign(base, { quote: span.text, start: span.start, end: span.end });
  if (suggestion) base.suggestion = suggestion;
  return base;
}

function allowed(text: string, allow: string[]): boolean {
  return allow.some((a) => a && text.includes(a));
}

export function detectAiFlavor(text: string, opts: AiFlavorOptions = {}): Issue[] {
  const out: Issue[] = [];
  const allow = (opts.allowPhrases ?? []).map((a) => a.trim()).filter(Boolean);
  const len = text.replace(/\s/gu, '').length;
  if (!len) return out;

  // 1. 套话与模板
  let templateHits: Issue[] = [];
  for (const rule of CLICHE_RULES) {
    rule.pattern.lastIndex = 0;
    for (const m of text.matchAll(rule.pattern)) {
      const span = { text: m[0], start: m.index, end: m.index + m[0].length };
      if (allowed(span.text, allow)) continue;
      const it = issue(rule.category, rule.severity, rule.message, span);
      if (rule.category === 'template') templateHits.push(it);
      else out.push(it);
    }
  }
  // 模板句只在密度过高时才报，偶尔用一次是正常的。
  if (per1000(templateHits.length, len) > TEMPLATE_PER_1000) {
    templateHits = templateHits.map((t) => ({ ...t, severity: 'warn' as const }));
    out.push(...templateHits);
  }

  // 2. 作品自定义套话
  for (const p of opts.extraPhrases ?? []) {
    const phrase = p.trim();
    if (!phrase || allowed(phrase, allow)) continue;
    let i = text.indexOf(phrase);
    while (i !== -1) {
      out.push(
        issue('cliche', 'warn', `作品禁用说法：“${phrase}”`, {
          text: phrase,
          start: i,
          end: i + phrase.length,
        }),
      );
      i = text.indexOf(phrase, i + phrase.length);
    }
  }

  // 3. 密度词
  for (const w of DENSITY_WORDS) {
    if (allowed(w, allow)) continue;
    const spans: { text: string; start: number; end: number }[] = [];
    let i = text.indexOf(w);
    while (i !== -1) {
      spans.push({ text: w, start: i, end: i + w.length });
      i = text.indexOf(w, i + w.length);
    }
    if (per1000(spans.length, len) > DENSITY_PER_1000) {
      for (const s of spans)
        out.push(issue('density', 'info', `“${w}”用了 ${spans.length} 次，密度偏高`, s));
    }
  }

  // 4. 结尾升华：最后一段里出现总结、预告、感悟。
  const paras = splitParagraphs(text);
  const last = paras[paras.length - 1];
  if (last) {
    const m =
      /(?:这一刻|那一刻|从此|终于明白|他知道|她知道|我知道|明白了|意识到)[^。！？]*(?:命运|未来|一切|人生|成长|意义|开始)/u.exec(
        last.text,
      );
    if (m) {
      const start = last.start + m.index;
      out.push(
        issue('ending', 'warn', '结尾在总结或升华，停在动作、对白或一个具体画面上更好', {
          text: m[0],
          start,
          end: start + m[0].length,
        }),
      );
    }
  }

  // 5. 句长单调
  const st = sentenceStats(text);
  if (st.count >= 15 && st.cv < 0.35) {
    out.push(
      issue(
        'monotone',
        'info',
        `句子长短太平均（变异系数 ${st.cv.toFixed(2)}），读起来像念稿。可以加几个很短的句子，或把一处动作写成长句。`,
      ),
    );
  }

  // 6. 跨章复读
  const repeatMin = opts.repeatMinLen ?? 8;
  for (const prev of opts.recentTexts ?? []) {
    for (const run of commonRuns(text, prev, repeatMin)) {
      if (allowed(run.text, allow)) continue;
      out.push(issue('repetition', 'warn', '这段话和前几章几乎一样', run));
    }
  }

  // 7. 照抄文风样本
  const copyMin = opts.copyMinLen ?? 12;
  for (const sample of opts.styleSamples ?? []) {
    for (const run of commonRuns(text, sample, copyMin)) {
      out.push(issue('copy', 'error', '照抄了文风样本里的句子，样本只能用来体会语感', run));
    }
  }

  return dedupe(out).sort((a, b) => (a.start ?? Infinity) - (b.start ?? Infinity));
}

/** 同一位置同一类别只留一条；范围被另一条完全覆盖的也去掉。 */
function dedupe(list: Issue[]): Issue[] {
  const out: Issue[] = [];
  for (const it of list) {
    const dup = out.some(
      (o) =>
        o.located &&
        it.located &&
        o.category === it.category &&
        o.start! <= it.start! &&
        o.end! >= it.end!,
    );
    if (!dup) {
      // 新的这条若覆盖了已有的，替换掉。
      for (let i = out.length - 1; i >= 0; i -= 1) {
        const o = out[i]!;
        if (
          o.located &&
          it.located &&
          o.category === it.category &&
          it.start! <= o.start! &&
          it.end! >= o.end!
        )
          out.splice(i, 1);
      }
      out.push(it);
    }
  }
  return out;
}

/** 句子级定位：把问题映射到所在句，供批量改写使用。 */
export function sentencesWithIssues(
  text: string,
  issues: Issue[],
): { start: number; end: number; text: string; problems: string[] }[] {
  const sents = splitSentences(text);
  const map = new Map<number, { start: number; end: number; text: string; problems: string[] }>();
  for (const it of issues) {
    if (!it.located || it.start === undefined) continue;
    const idx = sents.findIndex((s) => s.start <= it.start! && it.start! < s.end);
    if (idx === -1) continue;
    const s = sents[idx]!;
    const entry = map.get(idx) ?? { start: s.start, end: s.end, text: s.text, problems: [] };
    if (!entry.problems.includes(it.message)) entry.problems.push(it.message);
    map.set(idx, entry);
  }
  return [...map.entries()].sort((a, b) => a[0] - b[0]).map(([, v]) => v);
}
