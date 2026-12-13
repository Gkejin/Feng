/**
 * 从模型输出里把 JSON 抠出来：容忍 ```json 代码块、前后多余文字、<think> 段落、尾逗号。
 */

export class JsonExtractError extends Error {
  readonly raw: string;
  constructor(message: string, raw: string) {
    super(message);
    this.raw = raw;
    this.name = 'JsonExtractError';
  }
}

export function stripThink(text: string): string {
  let t = text.replace(/<think>[\s\S]*?<\/think>/giu, '');
  // 有的服务商会吞掉开头的 <think>，只留下结尾标记。
  const idx = t.toLowerCase().indexOf('</think>');
  if (idx !== -1) t = t.slice(idx + '</think>'.length);
  return t.trim();
}

function balancedSlice(text: string, open: '{' | '['): string | null {
  const close = open === '{' ? '}' : ']';
  const start = text.indexOf(open);
  if (start === -1) return null;
  let depth = 0;
  let inStr = false;
  let esc = false;
  for (let i = start; i < text.length; i += 1) {
    const ch = text[i]!;
    if (inStr) {
      if (esc) esc = false;
      else if (ch === '\\') esc = true;
      else if (ch === '"') inStr = false;
      continue;
    }
    if (ch === '"') inStr = true;
    else if (ch === open) depth += 1;
    else if (ch === close) {
      depth -= 1;
      if (depth === 0) return text.slice(start, i + 1);
    }
  }
  return null;
}

function tryParse(s: string): unknown {
  try {
    return JSON.parse(s);
  } catch {
    // 去掉尾逗号再试一次。
    try {
      return JSON.parse(s.replace(/,\s*([}\]])/g, '$1'));
    } catch {
      return undefined;
    }
  }
}

export function extractJson<T = unknown>(raw: string): T {
  const text = stripThink(raw);
  const fenced = /```(?:json)?\s*([\s\S]*?)```/iu.exec(text);
  const candidates: string[] = [];
  if (fenced?.[1]) candidates.push(fenced[1].trim());
  candidates.push(text.trim());
  for (const c of candidates) {
    const direct = tryParse(c);
    if (direct !== undefined) return direct as T;
    const obj = balancedSlice(c, '{');
    if (obj) {
      const v = tryParse(obj);
      if (v !== undefined) return v as T;
    }
    const arr = balancedSlice(c, '[');
    if (arr) {
      const v = tryParse(arr);
      if (v !== undefined) return v as T;
    }
  }
  throw new JsonExtractError('模型没有返回可解析的 JSON', raw);
}

// ── 宽松的字段读取，模型返回的结构常常不完全符合要求 ──

export function asString(v: unknown, fallback = ''): string {
  if (typeof v === 'string') return v.trim();
  if (typeof v === 'number' || typeof v === 'boolean') return String(v);
  return fallback;
}

export function asArray(v: unknown): unknown[] {
  return Array.isArray(v) ? v : [];
}

export function asRecord(v: unknown): Record<string, unknown> {
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
}

export function asStringList(v: unknown): string[] {
  if (typeof v === 'string')
    return v
      .split(/[\n、；;]+/u)
      .map((s) => s.trim())
      .filter(Boolean);
  return asArray(v)
    .map((x) => asString(x))
    .filter(Boolean);
}

export function asBool(v: unknown): boolean {
  return v === true || v === 'true' || v === 1;
}
