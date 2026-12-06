import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, extname, join, relative, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

// 机制手册的数值总表：从 apps/、plugins/、packages/ 扫「const 大写名 = 数字表达式」。
// 名字或紧挨着的注释带 MS、TIMEOUT、TTL、INTERVAL 的按毫秒换算成人话；生成结果放 docs/机制/数值总表.md。
// 同步 gen-code-docs 的做法：默认写出，传 --check 时只对比、过期就非零退出，方便以后接进 lint。
// 表达式只用自带的递归下降算 + - * / % 和括号，不执行源码里的任意代码。

export const OUT_FILE = 'docs/机制/数值总表.md';

const ROOT_DIRS = [
  { dir: 'apps', title: '应用' },
  { dir: 'plugins', title: '插件' },
  { dir: 'packages', title: '包' },
];
const SOURCE_EXTENSIONS = new Set(['.ts', '.tsx', '.mjs', '.cjs']);
/** 产物、依赖、测试都不算机制数值的来源。 */
const SKIP_DIRS = new Set([
  'node_modules',
  'dist',
  'test',
  'tests',
  '__tests__',
  'fixtures',
  '.cache',
  'coverage',
]);
const SKIP_FILE = /\.(?:test|spec)\.[cm]?[jt]sx?$|\.d\.[cm]?ts$/u;
const CONST_DECLARATION =
  /^\s*(?:export\s+)?const\s+([A-Z][A-Z0-9_]*)\s*(?::\s*[^=]+?)?=\s*([^;\n]+?)\s*;?\s*(?:\/\/.*)?$/u;
const DURATION_WORD = /(?:MS|TIMEOUT|TTL|INTERVAL)/iu;
const SENTENCE_END = /[\u3002\uFF01\uFF1F!?]|\.(?=\s|$|[\u4e00-\u9fff])/u;

function toPosix(path) {
  return path.replaceAll('\\', '/');
}

/** @param {string} repoRoot @param {string} folder */
function sourceFiles(repoRoot, folder) {
  const base = join(repoRoot, folder);
  if (!existsSync(base)) return [];
  const found = [];
  const walk = (dir) => {
    const entries = readdirSync(dir, { withFileTypes: true }).sort((a, b) =>
      a.name.localeCompare(b.name),
    );
    for (const entry of entries) {
      if (entry.isDirectory()) {
        if (!SKIP_DIRS.has(entry.name)) walk(join(dir, entry.name));
        continue;
      }
      if (!entry.isFile()) continue;
      const name = entry.name;
      if (!SOURCE_EXTENSIONS.has(extname(name))) continue;
      if (SKIP_FILE.test(name) || name.endsWith('.d.ts')) continue;
      found.push(join(dir, name));
    }
  };
  walk(base);
  return found;
}

/** 紧挨着声明上方的单行注释和块注释，按源码顺序拼成一行。 */
function commentTextAbove(lines, index) {
  const parts = [];
  let cursor = index - 1;
  while (cursor >= 0) {
    const line = lines[cursor].trim();
    if (line.startsWith('//')) {
      parts.unshift(line.replace(/^\/\/\s?/u, ''));
      cursor -= 1;
      continue;
    }
    if (line.includes('*/')) {
      const block = [];
      let innerCursor = cursor;
      for (; innerCursor >= 0; innerCursor -= 1) {
        const inner = lines[innerCursor].trim();
        block.unshift(
          inner
            .replace(/^\/\*\*?/u, '')
            .replace(/\*\/\s*$/u, '')
            .replace(/^\*\s?/u, ''),
        );
        if (inner.includes('/*')) break;
      }
      parts.unshift(...block);
      cursor = innerCursor - 1;
      continue;
    }
    break;
  }
  return parts
    .filter((part) => part.trim() !== '')
    .join(' ')
    .trim();
}

/** 注释只取第一句：中英文句号、叹号、问号都断句，小数里的点不算。 */
function firstSentence(text) {
  const clean = text.replace(/\s+/gu, ' ').trim();
  const match = SENTENCE_END.exec(clean);
  if (match === null) return clean;
  return clean.slice(0, match.index + match[0].length).trim();
}

/** @param {readonly string[]} lines @param {number} index */
export function firstCommentSentence(lines, index) {
  return firstSentence(commentTextAbove(lines, index));
}

/** @param {string} expression */
export function evaluateExpression(expression) {
  const source = expression.replaceAll('_', '').trim();
  if (source === '') return null;
  let pos = 0;
  const skip = () => {
    while (/\s/u.test(source[pos] ?? '')) pos += 1;
  };

  function parsePrimary() {
    skip();
    const sign = source[pos];
    if (sign === '+' || sign === '-') {
      pos += 1;
      const inner = parsePrimary();
      return inner === null ? null : sign === '-' ? -inner : inner;
    }
    if (source[pos] === '(') {
      pos += 1;
      const inner = parseSum();
      if (inner === null) return null;
      skip();
      if (source[pos] !== ')') return null;
      pos += 1;
      return inner;
    }
    const match = /^(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?/iu.exec(source.slice(pos));
    if (match === null) return null;
    pos += match[0].length;
    return Number(match[0]);
  }

  function parseProduct() {
    let value = parsePrimary();
    if (value === null) return null;
    for (;;) {
      skip();
      const op = source[pos];
      if (op !== '*' && op !== '/' && op !== '%') break;
      pos += 1;
      const right = parsePrimary();
      if (right === null) return null;
      value = op === '*' ? value * right : op === '/' ? value / right : value % right;
    }
    return value;
  }

  function parseSum() {
    let value = parseProduct();
    if (value === null) return null;
    for (;;) {
      skip();
      const op = source[pos];
      if (op !== '+' && op !== '-') break;
      pos += 1;
      const right = parseProduct();
      if (right === null) return null;
      value = op === '+' ? value + right : value - right;
    }
    return value;
  }

  const result = parseSum();
  skip();
  if (result === null || pos !== source.length) return null;
  return Number.isFinite(result) ? result : null;
}

/** @param {string} name @param {string} comment */
export function isDurationName(name, comment) {
  return DURATION_WORD.test(name) || DURATION_WORD.test(comment);
}

/** @param {number} value */
function formatNumber(value) {
  if (!Number.isFinite(value)) return String(value);
  if (!Number.isInteger(value)) return String(Number(value.toFixed(6)));
  return String(value).replace(/\B(?=(\d{3})+(?!\d))/gu, ',');
}

/** @param {number} value @param {boolean} duration */
export function formatHumanValue(value, duration) {
  if (!duration) return formatNumber(value);
  if (value < 1000) return formatNumber(value) + ' 毫秒';
  const units = [
    { name: '小时', size: 3_600_000 },
    { name: '分钟', size: 60_000 },
    { name: '秒', size: 1000 },
  ];
  for (const unit of units) {
    const scaled = value / unit.size;
    if (Number.isInteger(scaled)) return formatNumber(scaled) + ' ' + unit.name;
  }
  return formatNumber(Number((value / 1000).toFixed(6))) + ' 秒';
}

/** @param {string} text */
function escapeCell(text) {
  return text.replaceAll('|', '\\|').replaceAll('\n', ' ').trim();
}

/** @param {string} file */
function groupTitle(file) {
  const parts = file.split('/');
  const top = parts[0];
  const unit = parts[1] ?? '';
  const group = ROOT_DIRS.find((item) => item.dir === top);
  return group === undefined ? '其他' : group.title + '：' + unit;
}

/** @param {string} title */
function groupRank(title) {
  const index = ROOT_DIRS.findIndex((group) => title.startsWith(group.title + '：'));
  return index === -1 ? ROOT_DIRS.length : index;
}

/** @param {string} repoRoot */
export function collectMechanismNumbers(repoRoot) {
  const found = [];
  for (const group of ROOT_DIRS) {
    for (const file of sourceFiles(repoRoot, group.dir)) {
      const lines = readFileSync(file, 'utf8').split(/\r?\n/u);
      for (let index = 0; index < lines.length; index += 1) {
        const match = CONST_DECLARATION.exec(lines[index]);
        if (match === null) continue;
        const value = evaluateExpression(match[2]);
        if (value === null) continue;
        const name = match[1];
        const comment = firstCommentSentence(lines, index);
        found.push({
          name,
          value,
          file: toPosix(relative(repoRoot, file)),
          line: index + 1,
          comment,
          duration: isDurationName(name, comment),
        });
      }
    }
  }
  return found;
}

/** @param {string} repoRoot */
export function renderMechanismNumbers(repoRoot) {
  const byGroup = new Map();
  for (const entry of collectMechanismNumbers(repoRoot)) {
    const title = groupTitle(entry.file);
    if (!byGroup.has(title)) byGroup.set(title, []);
    byGroup.get(title).push(entry);
  }
  const titles = [...byGroup.keys()].sort(
    (a, b) => groupRank(a) - groupRank(b) || a.localeCompare(b, 'zh-CN'),
  );
  const lines = [
    '# 数值总表',
    '',
    '<!-- 本页由 `scripts/gen-mechanism-numbers.mjs` 从源码生成，别手改；改了源码跑 `node scripts/gen-mechanism-numbers.mjs`。 -->',
    '',
    '只收 apps/、plugins/、packages/ 里「const 大写名 = 数字表达式」的常量；名字或上方注释带 MS、TIMEOUT、TTL、INTERVAL 的按毫秒换算成人话。',
    '',
  ];
  for (const title of titles) {
    lines.push(
      '## ' + title,
      '',
      '| 名字 | 值 | 文件:行 | 注释第一句 |',
      '| --- | --- | --- | --- |',
    );
    const entries = byGroup
      .get(title)
      .sort(
        (a, b) => a.name.localeCompare(b.name) || a.file.localeCompare(b.file) || a.line - b.line,
      );
    for (const entry of entries) {
      const location = entry.file + ':' + entry.line;
      lines.push(
        '| `' +
          escapeCell(entry.name) +
          '` | ' +
          escapeCell(formatHumanValue(entry.value, entry.duration)) +
          ' | `' +
          escapeCell(location) +
          '` | ' +
          escapeCell(entry.comment || '—') +
          ' |',
      );
    }
    lines.push('');
  }
  return lines.join('\n') + '\n';
}

/** @param {string} repoRoot @param {string} [outputPath] */
export function writeMechanismNumbers(repoRoot, outputPath) {
  const target = outputPath === undefined ? join(repoRoot, OUT_FILE) : outputPath;
  const text = renderMechanismNumbers(repoRoot);
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, text, 'utf8');
  return target;
}

/** @param {string} repoRoot @param {string} [outputPath] */
export function checkMechanismNumbers(repoRoot, outputPath) {
  const target = outputPath === undefined ? join(repoRoot, OUT_FILE) : outputPath;
  const expected = renderMechanismNumbers(repoRoot);
  let actual = null;
  try {
    actual = readFileSync(target, 'utf8');
  } catch {
    // 缺文件按 null 处理。
  }
  const ok = actual === expected;
  const message = ok ? '数值总表最新' : actual === null ? '数值总表缺文件' : '数值总表过期';
  return { ok, expected, actual, message };
}

function parseCliArgs(argv) {
  let check = false;
  let rootArg;
  let outArg;
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--check') {
      check = true;
      continue;
    }
    if (arg === '--root' || arg === '--out') {
      const value = argv[index + 1];
      if (value === undefined || value.startsWith('--')) throw new Error(arg + ' 缺少路径');
      index += 1;
      if (arg === '--root') rootArg = value;
      else outArg = value;
      continue;
    }
    throw new Error('未知参数：' + arg);
  }
  const defaultRoot = fileURLToPath(new URL('..', import.meta.url));
  const root = rootArg === undefined ? defaultRoot : resolve(rootArg);
  const outputPath = outArg === undefined ? join(root, OUT_FILE) : resolve(outArg);
  return { check, root, outputPath };
}

function main() {
  let options;
  try {
    options = parseCliArgs(process.argv.slice(2));
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 2;
    return;
  }
  if (options.check) {
    const result = checkMechanismNumbers(options.root, options.outputPath);
    if (result.ok) {
      console.log('数值总表检查通过');
    } else {
      console.error(
        result.message +
          '：' +
          toPosix(relative(options.root, options.outputPath)) +
          '\n跑 node scripts/gen-mechanism-numbers.mjs 重新生成。',
      );
      process.exitCode = 1;
    }
    return;
  }
  const target = writeMechanismNumbers(options.root, options.outputPath);
  console.log('已生成 ' + toPosix(relative(options.root, target)));
}

const invokedFile =
  process.argv[1] === undefined ? '' : fileURLToPath(pathToFileURL(process.argv[1]));
if (invokedFile === fileURLToPath(import.meta.url)) main();
