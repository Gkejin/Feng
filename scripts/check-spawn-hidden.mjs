#!/usr/bin/env node
/**
 * 起子进程一律不弹黑框：风是桌面程序，起的每个控制台程序（node、git、powershell、cmd、taskkill……）
 * 没写 windowsHide: true，就会在用户桌面上闪一个终端窗口；后台派活、成员、Marvis、作业对象反复弹就是这个。
 * 这份检查扫 plugins/、packages/、apps/ 下的产品源码，找 spawn / spawnSync / exec / execFile /
 * execFileSync / execSync / fork 调用：选项里没有写死的 windowsHide: true 就报错；detached 起的后台
 * 进程还要求 stdio 不继承控制台（inherit 下来就等于把黑框交给子进程）。
 * 只管产品源码：测试自己起的子进程不进来（tests/ 不在扫描范围，*.test.* 也跳过）。
 * 用法：node scripts/check-spawn-hidden.mjs [目录…]（lint 里会跑）。
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));

/** 默认扫的范围：产品源码。 */
export const SCAN_ROOTS = ['plugins', 'packages', 'apps'];

const SKIP_DIRS = new Set([
  'node_modules',
  'dist',
  'build',
  '.git',
  '.cache',
  'coverage',
  'vendor',
  '发布',
  '运行数据',
  'sessions',
]);

const SOURCE_FILE = /\.(?:[cm]?[jt]sx?)$/u;
const TEST_FILE = /\.(?:test|spec)\.[cm]?[jt]sx?$/u;

/** 只有真引了 child_process 的文件才查，免得把别处的 exec（正则、数据库）当成起进程。 */
const CHILD_PROCESS_IMPORT = /(?:from\s*|require\(\s*|import\(\s*)['"](?:node:)?child_process['"]/u;

/** 起进程的调用名；也认 cp.spawnSync / child_process.spawn 这种带命名空间的写法。 */
const CALL =
  /(?<![\w$.])(?:(?:cp|child_process|childProcess)\s*\.\s*)?(spawnSync|spawn|execFileSync|execFile|execSync|exec|fork)\s*\(/gu;

/**
 * 选项对象可能落在第几个参数（从 0 数）：spawn / spawnSync / fork 有「命令 + 选项」这种两参写法，
 * exec / execSync 的第 2 个是回调，execFile 还能再省掉参数数组，所以按候选位置找，不按死一个下标。
 */
const OPTIONS_ARG_CANDIDATES = new Map([
  ['spawn', [1, 2]],
  ['spawnSync', [1, 2]],
  ['fork', [1, 2]],
  ['exec', [1, 2]],
  ['execSync', [1, 2]],
  ['execFile', [1, 2, 3]],
  ['execFileSync', [1, 2, 3]],
]);

/** 回调、箭头函数、参数数组、字符串都不是选项对象。 */
function isFunctionArg(text) {
  const trimmed = text.trim();
  if (trimmed === '') return true;
  if (trimmed.includes('=>')) return true;
  if (/^(?:async\s+)?function\b/u.test(trimmed)) return true;
  if (trimmed.startsWith('(') || trimmed.startsWith('[') || trimmed.startsWith('"')) return true;
  if (trimmed.startsWith("'") || trimmed.startsWith(BACKTICK)) return true;
  return false;
}

/** 标识符或属性路径（options、execOptions、this.options）才可能是选项变量。 */
function looksLikeIdentifier(text) {
  return /^[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*$/u.test(text.trim());
}

const BACKTICK = '\u0060';

/** 只转义正则里要紧的字符，正则字面量里不写插值。 */
function escapeRegExp(value) {
  return value.replace(/[|\\{}()[\]^$+*?.\-/]/gu, function (ch) {
    return '\\' + ch;
  });
}

/** 从 "(" 处把整段参数读出来：认字符串、模板串、注释和三种括号的嵌套。 */
function readArguments(source, openIndex) {
  const args = [];
  let depth = 0;
  let start = openIndex + 1;
  let i = openIndex;
  let quote = '';
  while (i < source.length) {
    const ch = source[i];
    if (quote !== '') {
      if (ch === '\\') {
        i += 2;
        continue;
      }
      if (ch === quote) quote = '';
      i += 1;
      continue;
    }
    if (ch === '/' && source[i + 1] === '/') {
      const end = source.indexOf('\n', i);
      i = end === -1 ? source.length : end;
      continue;
    }
    if (ch === '/' && source[i + 1] === '*') {
      const end = source.indexOf('*/', i + 2);
      i = end === -1 ? source.length : end + 2;
      continue;
    }
    if (ch === "'" || ch === '"' || ch === BACKTICK) {
      quote = ch;
      i += 1;
      continue;
    }
    if (ch === '(' || ch === '[' || ch === '{') {
      depth += 1;
      i += 1;
      continue;
    }
    if (ch === ')' || ch === ']' || ch === '}') {
      depth -= 1;
      if (depth === 0) {
        args.push(source.slice(start, i));
        return { args, end: i };
      }
      i += 1;
      continue;
    }
    if (ch === ',' && depth === 1) {
      args.push(source.slice(start, i));
      start = i + 1;
    }
    i += 1;
  }
  return { args, end: source.length };
}

/** 选项对象里有没有写死的 windowsHide: true。 */
function hasWindowsHide(text) {
  return /(?:^|[{,\s])windowsHide\s*:\s*true(?:[,}\s]|$)/u.test(text);
}

/** 选项对象里 detached 是不是 true（后台进程）。 */
function isDetached(text) {
  return /(?:^|[{,\s])detached\s*:\s*true(?:[,}\s]|$)/u.test(text);
}

/** 后台进程的 stdio 有没有继承控制台：继承下来就等于把黑框交给子进程。 */
function inheritsConsole(text) {
  const match = /(?:^|[{,\s])stdio\s*:\s*([^,}]+)/u.exec(text);
  if (match === null) return false;
  return /inherit/u.test(match[1] ?? '');
}

/** 传进来的选项是个标识符：在同一份文件里找它的对象字面量赋值；找不到（函数参数、外部变量）就核不了。 */
function resolveIdentifierOptions(source, name) {
  const pattern = new RegExp(
    '(?:const|let|var)\\s+' + escapeRegExp(name) + '\\s*(?::[^=]+)?=\\s*\\{',
    'u',
  );
  const match = pattern.exec(source);
  if (match === null) return null;
  const openIndex = match.index + match[0].length - 1;
  return readArguments(source, openIndex).args.join(',');
}

function lineOf(source, index) {
  return source.slice(0, index).split('\n').length;
}

/**
 * 一份源码里起进程的写法有没有漏 windowsHide。
 * 返回 [{ file, line, name, message }]，空数组表示这份文件没问题。
 */
export function spawnCallProblems(source, file = '<源码>') {
  if (!CHILD_PROCESS_IMPORT.test(source)) return [];
  const problems = [];
  CALL.lastIndex = 0;
  let match;
  while ((match = CALL.exec(source)) !== null) {
    const name = match[1] ?? '';
    const openIndex = match.index + match[0].length - 1;
    const lineStart = source.lastIndexOf('\n', match.index) + 1;
    const before = source.slice(lineStart, match.index);
    const { args, end } = readArguments(source, openIndex);
    const next = /[^\s]/u.exec(source.slice(end + 1));
    const nextChar = next === null ? '' : next[0];
    // 方法定义（TS 的 "): 返回类型"、对象里的 spawn(command) 后接花括号）都不是调用，跳过。
    if (nextChar === ':') continue;
    if (nextChar === '{' && /^(?:async|get|set|static)?$/u.test(before.trim())) continue;
    const line = lineOf(source, match.index);
    const candidates = (OPTIONS_ARG_CANDIDATES.get(name) ?? [1, 2]).map((index) =>
      (args[index] ?? '').trim(),
    );
    const literal = candidates.find((text) => text.startsWith('{'));
    const variable = candidates.find((text) => !isFunctionArg(text) && looksLikeIdentifier(text));
    const raw = literal ?? variable;
    if (raw === undefined) {
      problems.push({
        file,
        line,
        name,
        message: '没给选项对象，没地方写 windowsHide: true',
      });
      continue;
    }
    let optionsText = raw;
    if (!raw.startsWith('{')) {
      const resolved = resolveIdentifierOptions(source, raw);
      if (resolved === null) {
        problems.push({
          file,
          line,
          name,
          message: '选项 ' + raw + ' 核不了：就近改成 { ...' + raw + ', windowsHide: true }',
        });
        continue;
      }
      optionsText = resolved;
    }
    if (!hasWindowsHide(optionsText)) {
      problems.push({ file, line, name, message: '选项里没有写死的 windowsHide: true' });
      continue;
    }
    if (isDetached(optionsText) && inheritsConsole(optionsText)) {
      problems.push({
        file,
        line,
        name,
        message: 'detached 起的后台进程还继承控制台（stdio 里有 inherit），照样会弹窗',
      });
    }
  }
  return problems;
}

/** 收范围内要看的源码文件。 */
export function collectSourceFiles(roots = SCAN_ROOTS, root = ROOT) {
  const files = [];
  const walk = (dir) => {
    let entries;
    try {
      entries = readdirSync(join(root, dir), { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const rel = dir === '' ? entry.name : dir + sep + entry.name;
      if (entry.isDirectory()) {
        if (SKIP_DIRS.has(entry.name)) continue;
        walk(rel);
        continue;
      }
      if (!SOURCE_FILE.test(entry.name) || TEST_FILE.test(entry.name)) continue;
      files.push(rel);
    }
  };
  for (const dir of roots) walk(dir);
  return files;
}

/** 扫一圈，返回所有漏 windowsHide 的地方。 */
export function checkSpawnHidden(roots = SCAN_ROOTS, root = ROOT) {
  const problems = [];
  for (const file of collectSourceFiles(roots, root)) {
    let source;
    try {
      source = readFileSync(join(root, file), 'utf8');
    } catch {
      continue;
    }
    problems.push(...spawnCallProblems(source, file.split(sep).join('/')));
  }
  return problems;
}

function main() {
  const dirs = process.argv.slice(2);
  const problems = checkSpawnHidden(dirs.length === 0 ? SCAN_ROOTS : dirs);
  if (problems.length === 0) return 0;
  for (const problem of problems) {
    process.stderr.write(
      problem.file + ':' + problem.line + '  ' + problem.name + '：' + problem.message + '\n',
    );
  }
  process.stderr.write(
    '\n起子进程要写 windowsHide: true，后台进程再加 detached 和 stdio 不继承控制台，' +
      '否则用户桌面上会闪终端黑窗（见 AGENTS.md「起子进程不弹窗」）。\n',
  );
  return 1;
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exit(main());
}
