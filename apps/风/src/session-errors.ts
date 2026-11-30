// 会话报错归类：把风会话里报错的工具结果按原因分成几类、各数几条、各留两条样本，用来找每件活白花的请求。
// 只读会话文件，不改会话、不发模型请求。分类按报错原文认，认不出的归「其他」。
import { readFileSync } from 'node:fs';
import { basename } from 'node:path';
import { parseLines, sessionFiles } from './session-stats.ts';

/** 一类报错：名字、怎么认、工具层修过没有（修过的写修法，盘点时看得出还剩多少是新冒出来的）。 */
export interface ErrorKind {
  kind: string;
  pattern: RegExp;
  fixed?: string;
}

/** 先列的先认：一条报错只归一类。 */
export const ERROR_KINDS: readonly ErrorKind[] = [
  {
    kind: 'run_code 只给了 command',
    pattern: /Validation failed for tool "run_code"/,
    fixed: '2026-11-28 起按一条命令包成程序跑',
  },
  { kind: '别的工具参数不对', pattern: /Validation failed for tool/ },
  {
    kind: '误报超内存',
    pattern: /程序超出内存上限：(?![^\n]*out of memory)/,
    fixed: '2026-11-28 起只认 QuickJS 自己报内存的那几句',
  },
  {
    kind: 'shell 变量写进了模板字符串',
    pattern: /'[A-Z][A-Z0-9_]*' is not defined/,
    fixed: '2026-11-28 起报错后面补改法',
  },
  {
    kind: '当成 Node 去用',
    pattern:
      /'(?:process|require|Buffer|path|fs|module|exports|__dirname|__filename|global)' is not defined/,
    fixed: '2026-11-28 起报错后面补改法',
  },
  {
    kind: 'setTimeout、console 没定义',
    pattern: /'(?:setTimeout|console)' is not defined/,
    fixed: '2026-11-28 起程序里有 sleep、setTimeout、console',
  },
  { kind: '程序里用了没定义的名字', pattern: /is not defined/ },
  { kind: '命令超时', pattern: /timed out after/i },
  { kind: '5 分钟没输出被停', pattern: /分钟没有输出/ },
  { kind: '子调用超时', pattern: /子调用 \S+ 超过 \d+ms/ },
  {
    kind: '程序语法错',
    pattern: /这是你写的程序本身语法错|Expected '|SyntaxError|Unexpected token|Unterminated/,
  },
  { kind: '程序读了不存在的字段', pattern: /cannot read propert|of undefined|of null/i },
  {
    kind: '改文件对不上原文',
    pattern: /Could not find edits|occurrences of edits|Could not find the exact text/,
  },
  { kind: '文件或目录不存在', pattern: /ENOENT|no such file/i },
  { kind: '读的行号超出文件', pattern: /beyond end of file/ },
  { kind: '进程中断结果丢了', pattern: /进程中断/ },
  { kind: '直呼原生工具被拦', pattern: /请改用 run_code/ },
];

export const OTHER_KIND = '其他';

export interface ErrorReport {
  sessions: number;
  total: number;
  /** 每类条数，按条数从多到少。 */
  kinds: { kind: string; count: number; fixed?: string; samples: string[] }[];
}

function textOf(content: unknown): string {
  if (!Array.isArray(content)) return typeof content === 'string' ? content : '';
  return content
    .map((part) =>
      typeof part === 'object' &&
      part !== null &&
      typeof (part as { text?: unknown }).text === 'string'
        ? (part as { text: string }).text
        : '',
    )
    .join(' ');
}

/** 一条报错归哪一类。 */
export function classifyError(text: string): string {
  return ERROR_KINDS.find((kind) => kind.pattern.test(text))?.kind ?? OTHER_KIND;
}

/** 从若干会话文件或目录里数报错；sampleLimit 是每类留几条样本。 */
export function errorsForPaths(inputs: string[], sampleLimit = 2): ErrorReport {
  const files = sessionFiles(inputs);
  const byKind = new Map<string, { count: number; samples: string[] }>();
  let total = 0;
  for (const file of files) {
    for (const message of parseLines(readFileSync(file, 'utf8'))) {
      const record = message as { role?: unknown; isError?: unknown; toolName?: unknown };
      if (record.role !== 'toolResult' || record.isError !== true) continue;
      total += 1;
      const text = textOf(message.content).replace(/\s+/g, ' ');
      const kind = classifyError(text);
      const entry = byKind.get(kind) ?? { count: 0, samples: [] };
      entry.count += 1;
      if (entry.samples.length < sampleLimit) {
        const tool = typeof record.toolName === 'string' ? record.toolName : '?';
        entry.samples.push(`${basename(file).slice(0, 8)} ${tool}：${text.slice(0, 120)}`);
      }
      byKind.set(kind, entry);
    }
  }
  const kinds = [...byKind]
    .map(([kind, entry]) => ({
      kind,
      count: entry.count,
      ...(ERROR_KINDS.find((item) => item.kind === kind)?.fixed !== undefined
        ? { fixed: ERROR_KINDS.find((item) => item.kind === kind)?.fixed }
        : {}),
      samples: entry.samples,
    }))
    .sort((a, b) => b.count - a.count || a.kind.localeCompare(b.kind));
  return { sessions: files.length, total, kinds };
}

export function formatErrorReport(report: ErrorReport): string {
  const lines = [`${report.sessions} 个会话，报错的工具结果 ${report.total} 条`];
  for (const item of report.kinds) {
    lines.push(
      `${String(item.count).padStart(5)}  ${item.kind}${item.fixed ? `（${item.fixed}）` : ''}`,
    );
    for (const sample of item.samples) lines.push(`         ${sample}`);
  }
  return lines.join('\n');
}
