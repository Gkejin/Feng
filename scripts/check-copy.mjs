import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

// 文案里的数字两边留半角空格：界面设计规范 05 第 375 行「已改 4 项」「共 14 件」。
// 截图复核一张张挑过好几回（U43f3「停了不到1分钟」「排队的1件没动」），这里在源码里先挡：
// 去掉注释后，汉字紧挨阿拉伯数字，或汉字紧挨一个算数字的占位（模板 ${…}、JSX {…}）就报。
// 占位里带引号的（三元出标点或整句）不算数字。真要紧挨的，在那一行写注释「文案检查：放行」并写原因。

const HAN = '\\u4e00-\\u9fff';
const NUMERIC =
  /(?:count|Count|length|size|total|Total|limit|Limit|minutes|Minutes|seconds|Seconds|hours|Hours|days|Days|percent|Percent|number|Number|index|Index|toFixed|Math\.|\bn\b|\bN\b)/;
const PASS = '文案检查：放行';
const DIGIT_NEXT_TO_HAN = new RegExp(`[${HAN}][0-9]|[0-9][${HAN}]`, 'g');
const PLACEHOLDER = new RegExp(`([${HAN}])?\\$?\\{([^{}]*)\\}([${HAN}])?`, 'g');

/** 去掉行尾注释和行内块注释；引号、反引号里的 // 不算注释。 */
function codePart(line) {
  let quote = '';
  let out = '';
  for (let i = 0; i < line.length; i += 1) {
    const char = line[i];
    const next = line[i + 1];
    if (quote !== '') {
      out += char;
      if (char === '\\') {
        out += next ?? '';
        i += 1;
      } else if (char === quote) {
        quote = '';
      }
      continue;
    }
    if (char === '/' && next === '/') break;
    if (char === '/' && next === '*') {
      const end = line.indexOf('*/', i + 2);
      if (end < 0) break;
      i = end + 1;
      continue;
    }
    if (char === "'" || char === '"' || char === '`') quote = char;
    out += char;
  }
  return out;
}

/** 一行源码里的毛病，每处一句。注释行、写了放行的行不看。 */
export function copySpacingIssues(line) {
  const trimmed = line.trim();
  if (trimmed.startsWith('*') || trimmed.startsWith('/*') || line.includes(PASS)) return [];
  const code = codePart(line);
  const issues = [];
  for (const match of code.matchAll(DIGIT_NEXT_TO_HAN)) {
    issues.push(`「${match[0]}」数字和汉字之间要留半角空格`);
  }
  for (const match of code.matchAll(PLACEHOLDER)) {
    const [whole, before, expression = '', after] = match;
    if (before === undefined && after === undefined) continue;
    if (/['"`]/.test(expression) || !NUMERIC.test(expression)) continue;
    issues.push(`「${whole.trim()}」数字占位和汉字之间要留半角空格`);
  }
  return issues;
}

const SCAN_ROOTS = [
  join('apps', 'ui', 'src'),
  join('apps', 'shell'),
  join('apps', 'base', 'src'),
  join('packages', 'contracts', 'src'),
  'plugins',
];
const SKIP_DIRS = new Set(['node_modules', 'dist', 'coverage', '.git', 'release']);

function walk(dir, found) {
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return found;
  }
  for (const entry of entries) {
    const target = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (!SKIP_DIRS.has(entry.name)) walk(target, found);
    } else if (/\.(ts|tsx|mjs)$/.test(entry.name) && !/\.test\.|\.d\.ts$/.test(entry.name)) {
      found.push(target);
    }
  }
  return found;
}

/** 扫整个仓库会显示给人的源码，返回「文件:行: 说明」。 */
export function copySpacingProblems(repoRoot) {
  const problems = [];
  for (const root of SCAN_ROOTS) {
    for (const file of walk(join(repoRoot, root), [])) {
      const lines = readFileSync(file, 'utf8').split(/\r?\n/);
      lines.forEach((line, index) => {
        for (const issue of copySpacingIssues(line)) {
          problems.push(`${relative(repoRoot, file).split(sep).join('/')}:${index + 1}: ${issue}`);
        }
      });
    }
  }
  return problems;
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const repoRoot = process.argv[2] ?? join(dirname(fileURLToPath(import.meta.url)), '..');
  const problems = copySpacingProblems(repoRoot);
  if (problems.length > 0) {
    console.error(problems.join('\n'));
    console.error(`文案检查没过：${problems.length} 处数字和汉字紧挨着（规格 05 第 375 行）`);
    process.exit(1);
  }
}
