/**
 * 规格文字覆盖：第一期各屏规格里「」引起来的界面文字，逐条到界面代码里找，找不到的按屏列出来，
 * 人再判是没做还是改了说法（改了说法就回头改规格）。
 * 2026-11-26 查出各屏完成度是按节对提交、没逐行核，几屏「要加的」文字一直没做也没人发现。
 * 默认只报告、退出 0；加 --strict 时有缺就退出 1。后面跟屏文件名里的字只查那几屏，例：-- 01 03。
 */
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { extname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const 用户目录 = process.env.FENG_USER_DATA_DIR?.trim();
const specDir =
  用户目录 === undefined || 用户目录 === ''
    ? undefined
    : join(用户目录, '方案', '界面设计规范', '10-九、第一期各屏规格');
if (specDir === undefined || !existsSync(specDir)) {
  console.log('没设用户资料位置，跳过规格文字覆盖检查');
  process.exit(0);
}
const codeRoots = [
  'apps/ui/src',
  'apps/shell/src',
  'apps/shell/main.ts',
  'apps/shell/preload.ts',
  'plugins',
  'packages/contracts/src',
];
const skipDirs = new Set(['node_modules', 'dist', 'out', 'test-results', '.vite']);
// 这几节写的是来源、令牌、部件、键位和验收步骤，不是界面上的字
const skipSections = /^(来源|关联|令牌|部件|键盘|验收)/u;
// 占位、数字、示例时间、分隔符拆开，只找两个字以上的字面段
const splitter =
  /\{[^}]*\}|[0-9０-９]+(?:[:：.][0-9]+)?|…|\.\.\.|(?<![A-Za-z])N(?![A-Za-z])|\s·\s|\s\/\s|\s→\s|[[\]]/u;

function collect(path, out) {
  const info = statSync(path, { throwIfNoEntry: false });
  if (info === undefined) return;
  if (info.isDirectory()) {
    for (const name of readdirSync(path)) {
      if (!skipDirs.has(name)) collect(join(path, name), out);
    }
    return;
  }
  if (!['.ts', '.tsx', '.mjs', '.js', '.css'].includes(extname(path))) return;
  if (/\.(test|spec)\./u.test(path)) return;
  out.push(readFileSync(path, 'utf8'));
}

const sources = [];
for (const dir of codeRoots) collect(join(root, dir), sources);
const code = sources.join('\n');

const args = process.argv.slice(2);
const strict = args.includes('--strict');
const only = args.filter((arg) => !arg.startsWith('--'));
let total = 0;
for (const file of readdirSync(specDir).sort()) {
  if (only.length > 0 && !only.some((key) => file.includes(key))) continue;
  const lines = readFileSync(join(specDir, file), 'utf8').split(/\r?\n/u);
  let section = '';
  const missing = [];
  lines.forEach((line, index) => {
    const heading = /^##\s+(.*)$/u.exec(line);
    if (heading !== null) {
      section = heading[1] ?? '';
      return;
    }
    if (skipSections.test(section)) return;
    for (const match of line.matchAll(/「([^」]+)」/gu)) {
      const quote = match[1] ?? '';
      const chunks = quote
        .replace(/\*\*[^*]*\*\*/gu, '|')
        .split(splitter)
        .map((chunk) => chunk.trim())
        .filter((chunk) => chunk.length >= 2);
      const lost = chunks.filter((chunk) => !code.includes(chunk));
      if (lost.length > 0) {
        missing.push(
          `${index + 1}  [${section.slice(0, 18)}]  「${quote}」  缺：${lost.join(' | ')}`,
        );
      }
    }
  });
  total += missing.length;
  console.log(`\n== ${file}  没找到 ${missing.length} 条`);
  for (const row of missing) console.log(row);
}
console.log(`\n共 ${total} 条规格文字在界面代码里没找到`);
process.exit(strict && total > 0 ? 1 : 0);
