/**
 * 把一条命令行拆成真正会被执行的语句和词。
 *
 * 三处执行前守卫（共用工作区 git、结束进程、吃处理器的重活）共用：先把反斜杠、反引号、^ 接的行
 * 接回来，再按 ; && || | & 换行和括号拆语句，引号感知地分词（引号里的词仍算参数），遇到 bash -c、
 * powershell -Command、cmd /c 这类套壳就把里面那段命令递归展开。命令词取路径最后一段、去掉 .exe、
 * 不分大小写。写法看不透时（引号没闭合、套壳太深、命令词是变量）报 ambiguous，调用方按拿不准就拦。
 */

/** 一条语句切出来的词；command 是归一化后的命令词。 */
export interface ShellStatement {
  /** 引号已去掉、转义已还原的词，第一个通常是命令。 */
  readonly words: readonly string[];
  /** 命令词：路径最后一段、去掉 .exe、转小写。 */
  readonly command: string;
  /** 套壳展开的层数，直接写的是 0。 */
  readonly depth: number;
}

/** 整条命令的解析结果。 */
export interface ShellParse {
  /** 所有会被执行的语句，含套壳里展开出来的。 */
  readonly statements: readonly ShellStatement[];
  /** 有看不透的写法（引号没闭合、套壳太深、命令词是变量）。 */
  readonly ambiguous: boolean;
}

/** 一条语句切成词的结果。 */
export interface ShellWords {
  /** 引号已去掉、转义已还原的词。 */
  readonly words: readonly string[];
  /** 有看不透的写法（引号没闭合）。 */
  readonly ambiguous: boolean;
}

/** 拆语句的结果：语句原文，加上命令替换里包着、稍后照样要递归解析的命令。 */
export interface ShellSplit {
  /** 一条条语句的原文。 */
  readonly statements: readonly string[];
  /** $(...) 和反引号里包着的命令原文。 */
  readonly nested: readonly string[];
  /** 有看不透的写法（引号没闭合）。 */
  readonly ambiguous: boolean;
}

/** 续行写法：bash 的反斜杠、PowerShell 的反引号、cmd 的 ^。 */
const CONTINUATION_MARKS: ReadonlySet<string> = new Set(['\\', '`', '^']);

/** 套壳最多展开几层；再深就按拿不准处理，免得解析爆炸或成环。 */
const MAX_WRAPPER_DEPTH = 8;
/** 一条命令最多展开出几条语句；超出按拿不准处理。 */
const MAX_STATEMENTS = 512;
/** shell 语言的套壳命令名（归一化后）。 */
const SHELL_COMMANDS: ReadonlySet<string> = new Set(['bash', 'sh', 'zsh', 'dash', 'ksh']);
/** powershell 的套壳命令名。 */
const POWERSHELL_COMMANDS: ReadonlySet<string> = new Set(['powershell', 'pwsh']);
/** 只是外面套一层、真正跑的是后面那条命令的词。 */
const PREFIX_COMMANDS: ReadonlySet<string> = new Set([
  'env',
  'sudo',
  'nohup',
  'command',
  'exec',
  'xargs',
]);
/** 语句开头这些词不改变真正执行的是什么（取反、分组、循环关键字）。 */
const LEADING_KEYWORDS: ReadonlySet<string> = new Set([
  '!',
  '{',
  '}',
  'if',
  'then',
  'elif',
  'else',
  'do',
  'done',
  'while',
  'until',
  'time',
]);

interface TextSlice {
  /** 括号或反引号里包着的原文。 */
  readonly text: string;
  /** 收尾字符之后的下标。 */
  readonly end: number;
}

interface WrapperPayload {
  /** 套壳里那段命令的原文。 */
  readonly text: string;
  /** 这段命令看不透（例如 PowerShell 的 -EncodedCommand）。 */
  readonly ambiguous: boolean;
}

const wordAt = (words: readonly string[], index: number): string => words[index] ?? '';

/** 数一个字符出现了几次，反斜杠转义的不算。 */
function countUnescaped(text: string, target: string): number {
  let count = 0;
  for (let index = 0; index < text.length; index += 1) {
    if (text[index] === '\\') {
      index += 1;
      continue;
    }
    if (text[index] === target) count += 1;
  }
  return count;
}
/** 反斜杠、反引号、^ 接的下一行并回一行（shell / PowerShell / cmd 三种续行写法）。 */
function joinLineContinuations(command: string): string {
  const lines = command.replace(/\r\n/g, '\n').replace(/\r/g, '\n').split('\n');
  const kept: string[] = [];
  let carried: string | null = null;
  for (const line of lines) {
    const merged: string = (carried ?? '') + line;
    const trimmedEnd: string = merged.replace(/[ \t]+$/, '');
    const mark = trimmedEnd.slice(-1);
    // 成对反引号里的后一半是命令替换的收尾，不是 PowerShell 续行。
    const pairedBacktick = mark === '`' && countUnescaped(trimmedEnd, '`') % 2 === 0;
    if (trimmedEnd !== '' && CONTINUATION_MARKS.has(mark) && !pairedBacktick) {
      const head: string = trimmedEnd.slice(0, -1);
      // 续行符本身不执行；紧挨着的两段原本直接相连，中间没空格就补一个，
      // 免得 git\ + reset 粘成 gitreset 躲过识别。
      carried = /\s$/.test(head) ? head : `${head} `;
      continue;
    }
    kept.push(merged);
    carried = null;
  }
  if (carried !== null) kept.push(carried);
  return kept.join('\n');
}

/** 从 `(` 读到配对的 `)`；引号里的括号不算。 */
function readParenBody(text: string, openIndex: number): TextSlice | null {
  let depth = 0;
  let quote: '"' | "'" | null = null;
  for (let index = openIndex; index < text.length; index += 1) {
    const char = text[index] ?? '';
    if (quote === "'") {
      if (char === "'") quote = null;
      continue;
    }
    if (quote === '"') {
      if (char === '\\') {
        index += 1;
        continue;
      }
      if (char === '"') quote = null;
      continue;
    }
    if (char === "'" || char === '"') {
      quote = char;
      continue;
    }
    if (char === '(') {
      depth += 1;
      continue;
    }
    if (char === ')') {
      depth -= 1;
      if (depth === 0) return { text: text.slice(openIndex + 1, index), end: index + 1 };
    }
  }
  return null;
}

/** 从反引号读到收尾的反引号；反斜杠转义的不算收尾。 */
function readBacktickBody(text: string, openIndex: number): TextSlice | null {
  for (let index = openIndex + 1; index < text.length; index += 1) {
    const char = text[index] ?? '';
    if (char === '\\') {
      index += 1;
      continue;
    }
    if (char === '`') return { text: text.slice(openIndex + 1, index), end: index + 1 };
  }
  return null;
}

/** 按 ; && || | & 换行和括号拆语句；引号里的分隔符不算，命令替换另收一份。 */
export function splitShellStatements(command: string): ShellSplit {
  const text = joinLineContinuations(String(command));
  const statements: string[] = [];
  const nested: string[] = [];
  let current = '';
  let ambiguous = false;
  let quote: '"' | "'" | null = null;
  const flush = (): void => {
    const trimmed = current.trim();
    if (trimmed !== '') statements.push(trimmed);
    current = '';
  };
  let index = 0;
  while (index < text.length) {
    const char = text[index] ?? '';
    if (quote === "'") {
      current += char;
      if (char === "'") quote = null;
      index += 1;
      continue;
    }
    if (quote === '"') {
      if (char === '\\' && index + 1 < text.length) {
        current += char + (text[index + 1] ?? '');
        index += 2;
        continue;
      }
      if (char === '"') {
        quote = null;
        current += char;
        index += 1;
        continue;
      }
      if (char === '$' && (text[index + 1] ?? '') === '(') {
        const body = readParenBody(text, index + 1);
        if (body === null) {
          ambiguous = true;
          index += 2;
          continue;
        }
        nested.push(body.text);
        current += ' ';
        index = body.end;
        continue;
      }
      if (char === '`') {
        const body = readBacktickBody(text, index);
        if (body === null) {
          ambiguous = true;
          index += 1;
          continue;
        }
        nested.push(body.text);
        current += ' ';
        index = body.end;
        continue;
      }
      current += char;
      index += 1;
      continue;
    }
    if (char === "'" || char === '"') {
      quote = char;
      current += char;
      index += 1;
      continue;
    }
    if (char === '\\' && index + 1 < text.length) {
      current += char + (text[index + 1] ?? '');
      index += 2;
      continue;
    }
    if (char === '#') {
      flush();
      const newline = text.indexOf('\n', index);
      index = newline === -1 ? text.length : newline + 1;
      continue;
    }
    if (char === '$' && (text[index + 1] ?? '') === '(') {
      const body = readParenBody(text, index + 1);
      if (body === null) {
        ambiguous = true;
        index += 2;
        continue;
      }
      nested.push(body.text);
      index = body.end;
      continue;
    }
    if (char === '`') {
      const body = readBacktickBody(text, index);
      if (body === null) {
        ambiguous = true;
        index += 1;
        continue;
      }
      nested.push(body.text);
      index = body.end;
      continue;
    }
    if (
      char === '\n' ||
      char === ';' ||
      char === '&' ||
      char === '|' ||
      char === '(' ||
      char === ')'
    ) {
      flush();
      index += 1;
      continue;
    }
    current += char;
    index += 1;
  }
  if (quote !== null) ambiguous = true;
  flush();
  return { statements, nested, ambiguous };
}

/** 引号感知分词：引号里的词仍算一个参数，引号本身去掉。 */
export function tokenizeShellWords(statement: string): ShellWords {
  const words: string[] = [];
  let current = '';
  let hasWord = false;
  let ambiguous = false;
  let quote: '"' | "'" | null = null;
  const flush = (): void => {
    if (hasWord) words.push(current);
    current = '';
    hasWord = false;
  };
  let index = 0;
  while (index < statement.length) {
    const char = statement[index] ?? '';
    if (quote === "'") {
      if (char === "'") {
        quote = null;
      } else {
        current += char;
      }
      hasWord = true;
      index += 1;
      continue;
    }
    if (quote === '"') {
      if (char === '"') {
        quote = null;
        hasWord = true;
        index += 1;
        continue;
      }
      if (char === '\\' && index + 1 < statement.length) {
        const next = statement[index + 1] ?? '';
        current +=
          next === '"' || next === '\\' || next === '$' || next === '`' ? next : char + next;
      } else {
        current += char;
      }
      hasWord = true;
      index += 1;
      continue;
    }
    if (char === ' ' || char === '\t' || char === '\n') {
      flush();
      index += 1;
      continue;
    }
    if (char === "'" || char === '"') {
      quote = char;
      hasWord = true;
      index += 1;
      continue;
    }
    if (char === '\\' && index + 1 < statement.length) {
      current += statement[index + 1] ?? '';
      hasWord = true;
      index += 2;
      continue;
    }
    current += char;
    hasWord = true;
    index += 1;
  }
  if (quote !== null) ambiguous = true;
  flush();
  return { words, ambiguous };
}

/** 命令词：路径最后一段、去掉 .exe、转小写。 */
export function shellCommandWord(word: string): string {
  const trimmed = word.trim();
  const slash = Math.max(trimmed.lastIndexOf('/'), trimmed.lastIndexOf('\\'));
  const base = slash >= 0 ? trimmed.slice(slash + 1) : trimmed;
  return base.replace(/\.exe$/i, '').toLowerCase();
}

/** shell 语言的 -c：找到第一个带 c 的短选项，它后面整段都是要跑的命令。 */
function shellPayload(words: readonly string[]): readonly WrapperPayload[] {
  for (let index = 1; index < words.length; index += 1) {
    if (/^-[A-Za-z]*c[A-Za-z]*$/.test(wordAt(words, index))) {
      return [{ text: words.slice(index + 1).join(' '), ambiguous: false }];
    }
  }
  return [];
}

/** PowerShell 的 -Command / -c；-EncodedCommand、-File 里的命令看不见，按拿不准处理。 */
function powershellPayload(words: readonly string[]): readonly WrapperPayload[] {
  for (let index = 1; index < words.length; index += 1) {
    const flag = wordAt(words, index).toLowerCase();
    if (!flag.startsWith('-')) continue;
    const rest = flag.slice(1);
    if (rest !== '' && 'command'.startsWith(rest)) {
      return [{ text: words.slice(index + 1).join(' '), ambiguous: false }];
    }
    if (rest !== '' && ('encodedcommand'.startsWith(rest) || 'file'.startsWith(rest))) {
      return [{ text: '', ambiguous: true }];
    }
  }
  return [];
}

/** cmd 的 /c、/k：后面整段都是要跑的批处理命令。 */
function cmdPayload(words: readonly string[]): readonly WrapperPayload[] {
  for (let index = 1; index < words.length; index += 1) {
    const flag = wordAt(words, index).toLowerCase();
    if (flag === '/c' || flag === '/k') {
      return [{ text: words.slice(index + 1).join(' '), ambiguous: false }];
    }
    if (flag.startsWith('/c') || flag.startsWith('/k')) {
      const attached = wordAt(words, index).slice(2);
      const tail = words.slice(index + 1).join(' ');
      return [{ text: `${attached} ${tail}`.trim(), ambiguous: false }];
    }
  }
  return [];
}

/** env / sudo 这类只套一层的词：从每个不像选项、不像变量赋值的位置试起。 */
function prefixPayloads(words: readonly string[]): readonly WrapperPayload[] {
  const payloads: WrapperPayload[] = [];
  for (let index = 1; index < words.length; index += 1) {
    const candidate = wordAt(words, index);
    if (candidate.startsWith('-') || /^[A-Za-z_][A-Za-z0-9_]*=/.test(candidate)) continue;
    payloads.push({ text: words.slice(index).join(' '), ambiguous: false });
  }
  return payloads;
}

/** 把一条语句里的套壳拆出里面那段命令。 */
function wrapperPayloads(words: readonly string[]): readonly WrapperPayload[] {
  const command = shellCommandWord(wordAt(words, 0));
  if (SHELL_COMMANDS.has(command)) return shellPayload(words);
  if (POWERSHELL_COMMANDS.has(command)) return powershellPayload(words);
  if (command === 'cmd' || command === 'cmd.exe') return cmdPayload(words);
  if (PREFIX_COMMANDS.has(command)) return prefixPayloads(words);
  return [];
}

/** 去掉语句开头的取反、分组、循环关键字，剩下的第一个词才是命令。 */
function stripLeadingKeywords(words: readonly string[]): readonly string[] {
  let index = 0;
  while (index < words.length && LEADING_KEYWORDS.has(wordAt(words, index).toLowerCase())) {
    index += 1;
  }
  return words.slice(index);
}

/**
 * 解析一条命令行：拆语句、分词、把套壳和命令替换里的命令递归展开。
 * 拿不准就报 ambiguous，调用方按会还原别人改动处理。
 */
export function parseShellCommand(command: string): ShellParse {
  const statements: ShellStatement[] = [];
  let ambiguous = false;
  const queue: { readonly text: string; readonly depth: number }[] = [
    { text: String(command), depth: 0 },
  ];
  while (queue.length > 0) {
    const item = queue.shift();
    if (item === undefined) break;
    const split = splitShellStatements(item.text);
    if (split.ambiguous) ambiguous = true;
    const nestedDepth = item.depth + 1;
    for (const nestedText of split.nested) {
      if (nestedDepth > MAX_WRAPPER_DEPTH || statements.length >= MAX_STATEMENTS) {
        ambiguous = true;
        continue;
      }
      queue.push({ text: nestedText, depth: nestedDepth });
    }
    for (const raw of split.statements) {
      const tokenized = tokenizeShellWords(raw);
      if (tokenized.ambiguous) ambiguous = true;
      const words = stripLeadingKeywords(tokenized.words);
      if (words.length === 0) continue;
      const commandWord = shellCommandWord(wordAt(words, 0));
      if (commandWord === '') continue;
      // 命令词本身是变量、看不出跑的是什么，按拿不准处理。
      if (/[$%`]/.test(commandWord)) {
        ambiguous = true;
        continue;
      }
      if (statements.length >= MAX_STATEMENTS) {
        ambiguous = true;
        continue;
      }
      statements.push({ words, command: commandWord, depth: item.depth });
      const wrapperDepth = item.depth + 1;
      for (const payload of wrapperPayloads(words)) {
        if (payload.ambiguous) {
          ambiguous = true;
          continue;
        }
        if (payload.text.trim() === '') continue;
        if (wrapperDepth > MAX_WRAPPER_DEPTH || statements.length >= MAX_STATEMENTS) {
          ambiguous = true;
          continue;
        }
        queue.push({ text: payload.text, depth: wrapperDepth });
      }
    }
  }
  return { statements, ambiguous };
}
