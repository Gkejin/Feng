// 额度去向统计：从会话 jsonl 算每个会话的 token 用量（请求数、输入、读缓存、写缓存、输出）、
// 各工具结果的字数、同一文件被整篇读过的会话数。只读会话文件，不改会话、不发模型请求。
// usage 字段以落盘的为准：input 不含缓存，全部输入 = input + cacheRead + cacheWrite。
import { existsSync, readFileSync } from 'node:fs';
import { basename } from 'node:path';
import { parseLines, sessionFiles } from './session-stats.ts';

/** 分工具统计的工具名；其他名字统一记到 other。 */
export const KNOWN_TOOLS = [
  'read',
  'bash',
  'powershell',
  'ls',
  'edit',
  'write',
  'run_code',
] as const;
const OTHER = 'other';

type Json = Record<string, unknown>;

/** 单个会话的额度统计。 */
export interface SessionUsage {
  /** 会话编号，即 jsonl 文件名去掉扩展名。 */
  sessionId: string;
  /** 助手消息条数 = 模型请求次数。 */
  requests: number;
  /** 输入 token（不含读缓存、写缓存）。 */
  input: number;
  /** 读缓存的 token。 */
  cacheRead: number;
  /** 写缓存的 token。 */
  cacheWrite: number;
  /** 输出 token。 */
  output: number;
  /** 命中率 = 读缓存 ÷ 全部输入；全部输入为 0 时记 0。 */
  hitRate: number;
  /** 各工具结果的字数（Unicode 码点数，只算 text 块）。 */
  toolChars: Record<string, number>;
  /** 各工具的结果条数。 */
  toolResults: Record<string, number>;
  /** 整篇读过的文件：规范化路径 → 本会话里整篇读的次数。 */
  fullReads: Record<string, number>;
  /** run_code 代码里无法静态还原成字面量路径的整篇 read 调用数，不计入 fullReads。 */
  unresolvedReads: number;
  /** 首条用户消息里提到的任务卡路径；找不到则为空串。 */
  taskCardPath: string;
  /** 任务卡第一行；卡不存在或为空则为空串。 */
  taskCardTitle: string;
}

/** 多个会话的汇总。 */
export interface UsageTotal {
  sessions: number;
  requests: number;
  input: number;
  cacheRead: number;
  cacheWrite: number;
  output: number;
  /** 全部输入 = input + cacheRead + cacheWrite。 */
  allInput: number;
  /** 合计命中率 = 合计读缓存 ÷ 合计全部输入。 */
  hitRate: number;
  /** 平均每会话的请求次数、输入 token、输出 token。 */
  avgRequests: number;
  avgInput: number;
  avgOutput: number;
  toolChars: Record<string, number>;
  toolResults: Record<string, number>;
  /** 工具结果字数合计。 */
  toolCharsSum: number;
  unresolvedReads: number;
  /** 所有会话里整篇读过的文件，按出现的会话数降序、整篇读次数降序、路径升序。 */
  repeatedReads: { path: string; sessions: number; reads: number }[];
}

function num(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0;
}

function isObject(value: unknown): value is Json {
  return typeof value === 'object' && value !== null;
}

function textLength(content: unknown): number {
  if (typeof content === 'string') return [...content].length;
  if (!Array.isArray(content)) return 0;
  let n = 0;
  for (const part of content) {
    if (isObject(part) && part.type === 'text' && typeof part.text === 'string') {
      n += [...part.text].length;
    }
  }
  return n;
}

/** 去掉 JS 字符串字面量的引号，并还原反斜杠转义（路径里只需要 \\ → \）。 */
export function unquoteLiteral(raw: string): string {
  return raw.slice(1, -1).replace(/\\(.)/g, '$1');
}

/** 路径规范化：统一成反斜杠、去首尾空白。大小写保留，合并时另按小写比。 */
export function normalizePath(path: string): string {
  return path.trim().replace(/\//g, '\\');
}

const STRING_LITERAL = `"(?:[^"\\\\]|\\\\.)*"|'(?:[^'\\\\]|\\\\.)*'`;
// 代码里的 read 调用：read({ ... }) 或 read(表达式)；前面不能是标识符字符或点，避免匹配 myread(。
const READ_CALL = /(?<![\w.$])read\s*\(\s*(\{[^{}]*\}|[^)]*)\)/g;
// 变量声明：const/let/var 名 = 表达式;，用来还原 base + "文件.md" 这类路径。
const DECL = /\b(?:const|let|var)\s+(\w+)\s*=\s*([^;\n]+?)\s*;/g;
const PATH_VALUE = /(?:^|,)\s*path\s*:\s*([^,]+?)\s*(?=,|$)/;
const PARTIAL_KEY = /(?:^|,)\s*(?:offset|limit)\s*:/;
// 只认「字符串字面量或标识符」用 + 连起来的表达式，其他写法一律不猜。
const CONCAT_EXPR = new RegExp(
  `^\\s*(?:${STRING_LITERAL}|\\w+)(?:\\s*\\+\\s*(?:${STRING_LITERAL}|\\w+))*\\s*$`,
);
const CONCAT_TOKEN = new RegExp(`${STRING_LITERAL}|\\w+`, 'g');

/** 把 "a" + base + 'b' 这类拼接还原成字符串；认不出的返回 undefined。 */
export function evalConcat(expr: string, env: ReadonlyMap<string, string>): string | undefined {
  if (!CONCAT_EXPR.test(expr)) return undefined;
  let value = '';
  for (const tok of expr.matchAll(CONCAT_TOKEN)) {
    const t = tok[0];
    if (t.startsWith('"') || t.startsWith("'")) {
      value += unquoteLiteral(t);
    } else {
      const v = env.get(t);
      if (v === undefined) return undefined;
      value += v;
    }
  }
  return value;
}

/** 扫 run_code 的代码，返回整篇 read 还原出的路径列表和无法还原的整篇 read 数。 */
export function fullReadsInCode(code: string): { paths: string[]; unresolved: number } {
  const env = new Map<string, string>();
  for (const d of code.matchAll(DECL)) {
    const v = evalConcat(d[2], env);
    if (v !== undefined) env.set(d[1], v);
  }
  const paths: string[] = [];
  let unresolved = 0;
  for (const match of code.matchAll(READ_CALL)) {
    const arg = match[1].trim();
    let expr: string;
    if (arg.startsWith('{')) {
      const body = arg.slice(1, -1).trim();
      if (PARTIAL_KEY.test(body)) continue; // 带 offset/limit 的是分段读，不算整篇
      const pm = PATH_VALUE.exec(body);
      if (!pm) continue;
      expr = pm[1];
    } else {
      if (!arg) continue;
      expr = arg;
    }
    const v = evalConcat(expr, env);
    if (v === undefined) unresolved += 1;
    else paths.push(v);
  }
  return { paths, unresolved };
}

/** 记一次整篇读：Windows 路径不分大小写，同一文件的不同写法合并，显示用先出现的写法。 */
function countFullRead(
  fullReads: Record<string, number>,
  shownByLower: Map<string, string>,
  path: string,
): void {
  const norm = normalizePath(path);
  const lower = norm.toLowerCase();
  const shown = shownByLower.get(lower) ?? norm;
  shownByLower.set(lower, shown);
  fullReads[shown] = (fullReads[shown] ?? 0) + 1;
}

/** 从一条会话 jsonl 算额度统计（不含 sessionId 与任务卡）。 */
export function usageFromJsonl(
  text: string,
): Omit<SessionUsage, 'sessionId' | 'taskCardPath' | 'taskCardTitle'> {
  const messages = parseLines(text) as Json[];
  const out = {
    requests: 0,
    input: 0,
    cacheRead: 0,
    cacheWrite: 0,
    output: 0,
    hitRate: 0,
    toolChars: {} as Record<string, number>,
    toolResults: {} as Record<string, number>,
    fullReads: {} as Record<string, number>,
    unresolvedReads: 0,
  };
  // 记下每个 read 调用的整篇路径，结果报错（isError）时不算读过。
  const pendingFullRead = new Map<string, string>();
  const shownByLower = new Map<string, string>();

  for (const m of messages) {
    if (m.role === 'assistant') {
      out.requests += 1;
      const usage = isObject(m.usage) ? m.usage : {};
      out.input += num(usage.input);
      out.cacheRead += num(usage.cacheRead);
      out.cacheWrite += num(usage.cacheWrite);
      out.output += num(usage.output);
      if (!Array.isArray(m.content)) continue;
      for (const part of m.content) {
        if (!isObject(part) || part.type !== 'toolCall' || !isObject(part.arguments)) continue;
        const args = part.arguments;
        const id = typeof part.id === 'string' ? part.id : '';
        if (part.name === 'read') {
          const full = args.offset == null && args.limit == null;
          if (full && typeof args.path === 'string') pendingFullRead.set(id, args.path);
        } else if (part.name === 'run_code' && typeof args.code === 'string') {
          const found = fullReadsInCode(args.code);
          out.unresolvedReads += found.unresolved;
          for (const p of found.paths) countFullRead(out.fullReads, shownByLower, p);
        }
      }
    } else if (m.role === 'toolResult') {
      const name =
        typeof m.toolName === 'string' && (KNOWN_TOOLS as readonly string[]).includes(m.toolName)
          ? m.toolName
          : OTHER;
      out.toolResults[name] = (out.toolResults[name] ?? 0) + 1;
      out.toolChars[name] = (out.toolChars[name] ?? 0) + textLength(m.content);
      const id = typeof m.toolCallId === 'string' ? m.toolCallId : '';
      const path = pendingFullRead.get(id);
      if (path !== undefined) {
        pendingFullRead.delete(id);
        if (m.isError !== true) countFullRead(out.fullReads, shownByLower, path);
      }
    }
  }
  const allInput = out.input + out.cacheRead + out.cacheWrite;
  out.hitRate = allInput ? out.cacheRead / allInput : 0;
  return out;
}

/** 从会话首条用户消息里找任务卡路径（形如 `X:\...\任务.md`）。 */
export function taskCardPathFrom(text: string): string {
  const first = parseLines(text).find((m) => (m as Json).role === 'user') as Json | undefined;
  if (!first) return '';
  const body = Array.isArray(first.content)
    ? first.content
        .filter((p) => isObject(p) && typeof p.text === 'string')
        .map((p) => (p as Json).text)
        .join(' ')
    : typeof first.content === 'string'
      ? first.content
      : '';
  const hit = /([A-Za-z]:\\[^\s，,]+?\.md)/.exec(body);
  return hit ? hit[1] : '';
}

function firstLine(path: string): string {
  if (!path || !existsSync(path)) return '';
  const line = readFileSync(path, 'utf8')
    .split(/\r?\n/)
    .find((l) => l.trim());
  return line ? line.trim() : '';
}

/** 统计单个会话文件。 */
export function usageForFile(file: string): SessionUsage {
  const text = readFileSync(file, 'utf8');
  const taskCardPath = taskCardPathFrom(text);
  return {
    sessionId: basename(file, '.jsonl'),
    ...usageFromJsonl(text),
    taskCardPath,
    taskCardTitle: firstLine(taskCardPath),
  };
}

/** 统计目录或文件列表里的全部会话，顺序同 sessionFiles。 */
export function usageForPaths(inputs: string[]): SessionUsage[] {
  return sessionFiles(inputs).map((file) => usageForFile(file));
}

/** 汇总多个会话：合计、平均、工具字数、重复读文件。 */
export function aggregateUsage(sessions: SessionUsage[]): UsageTotal {
  const t = {
    requests: 0,
    input: 0,
    cacheRead: 0,
    cacheWrite: 0,
    output: 0,
    unresolvedReads: 0,
  };
  const toolChars: Record<string, number> = {};
  const toolResults: Record<string, number> = {};
  // 按小写路径跨会话合并，显示用先遇到的写法。
  const readSessions = new Map<string, { path: string; sessions: number; reads: number }>();
  for (const s of sessions) {
    t.requests += s.requests;
    t.input += s.input;
    t.cacheRead += s.cacheRead;
    t.cacheWrite += s.cacheWrite;
    t.output += s.output;
    t.unresolvedReads += s.unresolvedReads;
    for (const [k, v] of Object.entries(s.toolChars)) toolChars[k] = (toolChars[k] ?? 0) + v;
    for (const [k, v] of Object.entries(s.toolResults)) toolResults[k] = (toolResults[k] ?? 0) + v;
    const perSession = new Map<string, { path: string; reads: number }>();
    for (const [path, count] of Object.entries(s.fullReads)) {
      const lower = path.toLowerCase();
      const e = perSession.get(lower) ?? { path, reads: 0 };
      e.reads += count;
      perSession.set(lower, e);
    }
    for (const [lower, e] of perSession) {
      const entry = readSessions.get(lower) ?? { path: e.path, sessions: 0, reads: 0 };
      entry.sessions += 1;
      entry.reads += e.reads;
      readSessions.set(lower, entry);
    }
  }
  const allInput = t.input + t.cacheRead + t.cacheWrite;
  const n = sessions.length || 1;
  const repeatedReads = [...readSessions.values()]
    .map((v) => ({ path: v.path, sessions: v.sessions, reads: v.reads }))
    .sort(
      (a, b) =>
        b.sessions - a.sessions ||
        b.reads - a.reads ||
        (a.path < b.path ? -1 : a.path > b.path ? 1 : 0),
    );
  return {
    sessions: sessions.length,
    ...t,
    allInput,
    hitRate: allInput ? t.cacheRead / allInput : 0,
    avgRequests: t.requests / n,
    avgInput: t.input / n,
    avgOutput: t.output / n,
    toolChars,
    toolResults,
    toolCharsSum: Object.values(toolChars).reduce((a, b) => a + b, 0),
    repeatedReads,
  };
}

function pct(part: number, whole: number): string {
  return whole ? `${((part / whole) * 100).toFixed(1)}%` : '0.0%';
}

/** 人读报告：每个会话一行，然后是工具字数表和重复读文件前 20。 */
export function formatUsageReport(sessions: SessionUsage[], total: UsageTotal): string {
  const lines: string[] = [];
  lines.push('会话编号\t请求数\t输入\t读缓存\t命中率\t写缓存\t输出');
  for (const s of sessions) {
    lines.push(
      [
        s.sessionId,
        s.requests,
        s.input,
        s.cacheRead,
        pct(s.cacheRead, s.input + s.cacheRead + s.cacheWrite),
        s.cacheWrite,
        s.output,
      ].join('\t'),
    );
  }
  lines.push(
    [
      `合计 ${total.sessions} 个会话`,
      total.requests,
      total.input,
      total.cacheRead,
      pct(total.cacheRead, total.allInput),
      total.cacheWrite,
      total.output,
    ].join('\t'),
  );
  lines.push(
    [
      '平均每会话',
      total.avgRequests.toFixed(1),
      total.avgInput.toFixed(1),
      (total.cacheRead / (total.sessions || 1)).toFixed(1),
      '',
      (total.cacheWrite / (total.sessions || 1)).toFixed(1),
      total.avgOutput.toFixed(1),
    ].join('\t'),
  );
  lines.push('');
  lines.push('工具\t结果条数\t结果字数\t占比');
  for (const name of [...KNOWN_TOOLS, OTHER]) {
    lines.push(
      [
        name,
        total.toolResults[name] ?? 0,
        total.toolChars[name] ?? 0,
        pct(total.toolChars[name] ?? 0, total.toolCharsSum),
      ].join('\t'),
    );
  }
  lines.push('');
  lines.push('重复整篇读的文件（前 20）\t会话数\t整篇读次数');
  for (const r of total.repeatedReads.slice(0, 20)) {
    lines.push(`${r.path}\t${r.sessions}\t${r.reads}`);
  }
  lines.push('');
  lines.push(`run_code 里无法还原路径的整篇读: ${total.unresolvedReads} 次（未计入重复读）`);
  return lines.join('\n');
}

/** 机器读的 JSON 输出。 */
export function formatUsageJson(sessions: SessionUsage[], total: UsageTotal): string {
  return `${JSON.stringify({ sessions, total }, null, 2)}\n`;
}
