/** 中文文本切分工具。所有位置都是 JS 字符串下标（UTF-16），方便直接在编辑器里定位。 */

export interface Span {
  text: string;
  start: number;
  end: number;
}

/** 按段落切分（空行或换行）。 */
export function splitParagraphs(text: string): Span[] {
  const out: Span[] = [];
  const re = /[^\n]+/g;
  for (const m of text.matchAll(re)) {
    const raw = m[0];
    if (raw.trim() === '') continue;
    out.push({ text: raw, start: m.index, end: m.index + raw.length });
  }
  return out;
}

/**
 * 按句切分。句末标点后若紧跟右引号/右括号，一并归入本句。
 */
export function splitSentences(text: string): Span[] {
  const out: Span[] = [];
  const re = /[^。！？!?…\n]+(?:[。！？!?]+|…+)?[”’」』）)]*|[^\n]+$/g;
  for (const m of text.matchAll(re)) {
    const raw = m[0];
    const trimmedStart = raw.length - raw.trimStart().length;
    const body = raw.trim();
    if (!body) continue;
    const start = m.index + trimmedStart;
    out.push({ text: body, start, end: start + body.length });
  }
  return out;
}

/**
 * 取文本末尾约 maxChars 个字符，尽量从段落开头切，避免半句开场。
 */
export function tailByParagraph(text: string, maxChars: number): string {
  const t = text.trim();
  if (t.length <= maxChars) return t;
  const paras = splitParagraphs(t);
  let acc = '';
  for (let i = paras.length - 1; i >= 0; i -= 1) {
    const p = paras[i]!.text;
    const next = acc ? `${p}\n${acc}` : p;
    if (next.length > maxChars) {
      if (!acc) {
        // 最后一段本身就超长：从句子边界切。
        const sents = splitSentences(p);
        let s = '';
        for (let j = sents.length - 1; j >= 0; j -= 1) {
          const cand = sents[j]!.text + s;
          if (cand.length > maxChars) break;
          s = cand;
        }
        return s || p.slice(-maxChars);
      }
      break;
    }
    acc = next;
  }
  return acc;
}

/** 截到 maxChars，尽量在句末断开，末尾加省略号。 */
export function clip(text: string, maxChars: number): string {
  const t = text.trim();
  if (t.length <= maxChars) return t;
  const cut = t.slice(0, maxChars);
  const lastStop = Math.max(
    cut.lastIndexOf('。'),
    cut.lastIndexOf('！'),
    cut.lastIndexOf('？'),
    cut.lastIndexOf('\n'),
  );
  return (lastStop > maxChars * 0.5 ? cut.slice(0, lastStop + 1) : cut) + '……';
}

/** 第一句（用于“前情一句话”）。 */
export function firstSentence(text: string, maxChars = 80): string {
  const s = splitSentences(text.trim())[0]?.text ?? '';
  return clip(s, maxChars);
}

/** 所有出现位置。 */
export function findAll(haystack: string, needle: string): number[] {
  const out: number[] = [];
  if (!needle) return out;
  let i = haystack.indexOf(needle);
  while (i !== -1) {
    out.push(i);
    i = haystack.indexOf(needle, i + needle.length);
  }
  return out;
}

/** 规范化用于比对：去掉空白和常见标点。 */
export function normalizeForMatch(text: string): string {
  return text.replace(/[\s，。！？、；：“”‘’「」『』（）()《》,.!?;:'"…—-]/gu, '');
}

/**
 * 在正文里找到一段引文的位置。先精确匹配，找不到再忽略空白和标点匹配
 * （模型复制原句时常常改动标点）。都找不到返回 null。
 */
export function locate(text: string, quote: string): { start: number; end: number } | null {
  const q = quote.trim();
  if (!q) return null;
  const i = text.indexOf(q);
  if (i !== -1) return { start: i, end: i + q.length };
  const nq = normalizeForMatch(q);
  if (nq.length < 4) return null;
  const idx: number[] = [];
  let norm = '';
  for (let k = 0; k < text.length; k += 1) {
    const c = text[k]!;
    if (normalizeForMatch(c)) {
      norm += c;
      idx.push(k);
    }
  }
  const j = norm.indexOf(nq);
  if (j === -1) return null;
  return { start: idx[j]!, end: idx[j + nq.length - 1]! + 1 };
}
