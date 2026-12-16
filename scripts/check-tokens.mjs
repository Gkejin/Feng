import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

// 跨段检查：stylelint 只看单个声明，这里管「三套主题是否对齐、引用是否有定义、
// 业务代码里是否绕过令牌、焦点环是否被抹掉」这四件它看不见的事。
const stagedMode = process.argv[2] === '--staged';
const rootArgument = process.argv.slice(2).find((arg) => !arg.startsWith('--'));
const repoRoot = stagedMode
  ? process.cwd()
  : (rootArgument ?? join(dirname(fileURLToPath(import.meta.url)), '..'));
const stagedFiles = stagedMode ? process.argv.slice(3) : [];
const tokensRelative = join('apps/ui', 'src', 'styles', 'tokens.css');
const themeFiles = ['eye-care.css', 'paper.css', 'ink.css'].map((name) =>
  join('apps/ui', 'src', 'styles', 'themes', name),
);
const tokenFiles = [tokensRelative, ...themeFiles];
const scanRoots = [join('apps', 'ui', 'src'), 'plugins'];
const skipDirs = new Set(['node_modules', 'dist', 'coverage', '.git']);
const problems = [];
/**
 * tsx 类名里的字号、行高漏洞：text-[17px] 这类任意值、leading-8 这类 Tailwind 自带行高、
 * 风的字阶里没有的 Tailwind 自带字号（text-xs、text-5xl…text-9xl；sm、base、lg、xl、2xl–4xl
 * 已在 tailwind.css 的 @theme 里改登记成风的令牌，可以用）。前面跟着 - 或字母的（var(--text-sm)）不算。
 */
const TSX_TYPE_BYPASS =
  /(?<![-\w])(?:text-\[\d[^\]]*\]|leading-\[\d[^\]]*\]|leading-(?:\d+|none|tight|snug|normal|relaxed|loose)(?![\w-])|text-(?:xs|[5-9]xl)(?![\w-]))/g;

function report(file, message) {
  problems.push(`${file.split(sep).join('/')}: ${message}`);
}

function walk(dir, found = []) {
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return found;
  }
  for (const entry of entries) {
    const target = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (!skipDirs.has(entry.name)) walk(target, found);
    } else if (/\.(css|tsx|ts)$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name)) {
      found.push(target);
    }
  }
  return found;
}

function declarations(block) {
  return new Set([...block.matchAll(/(--[\w-]+)\s*:/g)].map((match) => match[1]));
}

function themedBlock(css, theme) {
  const at = css.search(new RegExp(`data-theme=["']${theme}["']`));
  if (at < 0) return '';
  const open = css.indexOf('{', at);
  return css.slice(open + 1, css.indexOf('}', open));
}

const tokenPaths = tokenFiles.map((file) => join(repoRoot, file));
const tokensPath = tokenPaths[0];
let tokens;
try {
  tokens = tokenPaths.map((file) => readFileSync(file, 'utf8')).join('\n');
} catch {
  console.error(`找不到令牌文件 ${tokenFiles.join('、')}`);
  process.exit(1);
}

// 每份令牌文件里的浅色、深色两块都要对齐：三套主题各在自己那份里，tokens.css 没有主题块时两边都是空的。
for (const file of tokenPaths) {
  const css = readFileSync(file, 'utf8');
  const light = declarations(themedBlock(css, 'light'));
  const dark = declarations(themedBlock(css, 'dark'));
  for (const name of light) {
    if (!dark.has(name)) problems.push(`${file.split(sep).join('/')} 深色漏改：${name}`);
  }
  for (const name of dark) {
    if (!light.has(name)) problems.push(`${file.split(sep).join('/')} 浅色漏改：${name}`);
  }
}

// 排位：三套主题包里同名字号、间距令牌的大小顺序必须一样（字号改造清单第 5 条），
// 否则用 --text-label 写的按钮和用 --text-sm 写的说明，换个主题包就大小颠倒。
const TEXT_ORDER = ['caption', 'sm', 'label', 'base', 'lg', 'xl', '2xl', '3xl', '4xl'];
function pxOf(value) {
  const match = /^\s*(-?\d*\.?\d+)(rem|px)\s*$/u.exec(value);
  if (match === null) return null;
  return match[2] === 'rem' ? Number(match[1]) * 16 : Number(match[1]);
}
function valuesOf(block, prefix) {
  const found = new Map();
  for (const match of block.matchAll(new RegExp(`(--${prefix}-[\\w-]+)\\s*:\\s*([^;]+);`, 'g'))) {
    found.set(match[1], match[2]);
  }
  return found;
}
function checkOrder(file, theme, names, values) {
  let previous = null;
  for (const name of names) {
    if (!values.has(name)) continue;
    const px = pxOf(values.get(name));
    if (px === null) continue;
    if (previous !== null && px <= previous.px) {
      problems.push(
        `${relative(repoRoot, file).split(sep).join('/')} ${theme} 排位不对：${name}（${String(px)}px）不大于 ${previous.name}（${String(previous.px)}px）`,
      );
    }
    previous = { name, px };
  }
}
for (const file of tokenPaths.slice(1)) {
  const css = readFileSync(file, 'utf8');
  for (const theme of ['light', 'dark']) {
    const block = themedBlock(css, theme);
    checkOrder(
      file,
      theme,
      TEXT_ORDER.map((name) => `--text-${name}`),
      valuesOf(block, 'text'),
    );
    const spaces = valuesOf(block, 'space');
    const spaceNames = [...spaces.keys()]
      .filter((name) => /^--space-\d+(?:-5)?$/u.test(name))
      .sort(
        (a, b) => Number(a.slice(8).replace('-5', '.5')) - Number(b.slice(8).replace('-5', '.5')),
      );
    checkOrder(file, theme, spaceNames, spaces);
  }
}

const defined = declarations(tokens);
const tokenSourceFiles = new Set(tokenPaths);
function isUnder(file, dir) {
  const rel = relative(dir, file);
  return rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
}

const defaultFiles = scanRoots.flatMap((root) => walk(join(repoRoot, root)));
const stagedCandidates = stagedFiles
  .map((file) => resolve(repoRoot, file))
  .filter((file) => /\.(?:css|tsx|ts)$/.test(file))
  .filter((file) => !/\.test\.tsx?$/.test(file))
  .filter((file) => scanRoots.some((root) => isUnder(file, join(repoRoot, root))));
const files = stagedMode
  ? [...new Set([tokensPath, ...stagedCandidates])]
  : [tokensPath, ...defaultFiles];
for (const file of files) {
  const text = readFileSync(file, 'utf8');
  const where = relative(repoRoot, file);
  for (const match of text.matchAll(/var\((--[\w-]+)/g)) {
    if (!defined.has(match[1])) report(where, `引用了没有定义的令牌 ${match[1]}`);
  }
  if (tokenSourceFiles.has(file)) continue;
  for (const match of text.matchAll(/#[0-9a-fA-F]{3,8}\b/g)) {
    report(where, `写了裸色值 ${match[0]}，改用令牌`);
  }
  for (const match of text.matchAll(/\b(?:rgba?|hsla?)\(/g)) {
    report(where, `写了裸 ${match[0]}…)，改用令牌`);
  }
  for (const match of text.matchAll(
    /(?:font-size|fontSize)\s*:\s*['"]?[^;'"\n]*?\d+(?:\.\d+)?px/g,
  )) {
    report(where, `字号写了裸 px（${match[0].trim()}），改用 --text-* 令牌`);
  }
  if (file.endsWith('.css') && file.split(sep).includes('plugins')) {
    for (const match of text.matchAll(/\d+(?:\.\d+)?(?:vw|vh|vmin|vmax)\b/g)) {
      report(where, `面板尺寸用了 ${match[0]}，只能用容器查询或百分比`);
    }
  }
  if (file.endsWith('.tsx')) {
    // 类名里绕过令牌的字号、行高：stylelint 只看 CSS，裸 px 那条只认 font-size 写法，Tailwind 类名要在这里拦。
    for (const match of text.matchAll(TSX_TYPE_BYPASS)) {
      report(
        where,
        `类名 ${match[0]} 绕过了字号令牌，改用 text-[length:var(--text-*)]、leading-[var(--leading-*)]`,
      );
    }
    if (/outline\s*:\s*['"](?:none|0)['"]/.test(text)) {
      report(where, '内联样式抹掉了 outline，焦点环没有等效替代');
    }
    continue;
  }
  for (const block of text.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const body = block[2];
    if (
      /outline\s*:\s*(?:none|0)\b/.test(body) &&
      !/var\(--(?:c-focus-ring|focus-ring)/.test(body)
    ) {
      report(where, `outline: none 没有等效焦点替代（${block[1].trim()}）`);
    }
  }
}

// 设计约束（界面架构重整「设计约束」第 2、3 条），只看业务代码，令牌文件本身不算：
// 一、蓝色只给键盘焦点：--c-info、--c-info-soft 不许再拿来铺底、标选中、做提示或链接字。
//     焦点框用 --c-focus-ring；选中用加深边框（--c-border）或暖灰底（--c-surface-selected）；提示用主题自己的暖色。
// 二、小于正文字号的字（--text-caption、--text-sm 和同名类名）按文件登记在 scripts/small-text-registry.json：
//     只许减不许加。删掉了就跑 `node scripts/check-tokens.mjs --重记小字` 把登记数改小；
//     真要多留一处，手改登记数并在 why 里写原因（多半该放进悬停提示，或者改用正文字号）。
const INFO_COLOR = /var\((--c-info(?:-soft)?)\)/g;
const SMALL_TEXT_CSS = /var\(--text-(?:caption|sm)\)/g;
const SMALL_TEXT_CLASS = /(?<![-\w])text-(?:caption|sm)(?![-\w])/g;
const registryRelative = join('scripts', 'small-text-registry.json');
const registryPath = join(repoRoot, registryRelative);
const rewriteRegistry = process.argv.includes('--重记小字');

function slash(path) {
  return path.split(sep).join('/');
}

function readRegistry() {
  try {
    const parsed = JSON.parse(readFileSync(registryPath, 'utf8'));
    return parsed !== null && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

function registeredCount(entry) {
  const count = Number(entry?.count);
  return Number.isFinite(count) ? count : 0;
}

const smallTextCounts = new Map();
for (const file of files) {
  if (tokenSourceFiles.has(file)) continue;
  const text = readFileSync(file, 'utf8');
  const where = slash(relative(repoRoot, file));
  for (const match of text.matchAll(INFO_COLOR)) {
    report(
      where,
      `用了 ${match[1]}：蓝色只给键盘焦点框（--c-focus-ring），选中用加深边框或 --c-surface-selected，提示用主题暖色`,
    );
  }
  let count = [...text.matchAll(SMALL_TEXT_CSS)].length;
  if (file.endsWith('.tsx')) count += [...text.matchAll(SMALL_TEXT_CLASS)].length;
  if (count > 0) smallTextCounts.set(where, count);
}

const registry = readRegistry();
if (rewriteRegistry && !stagedMode) {
  // 只往小里改：比登记多的照旧报错，等人手改登记写原因。
  const next = {};
  for (const [file, entry] of Object.entries(registry).sort(([a], [b]) => a.localeCompare(b))) {
    const now = smallTextCounts.get(file) ?? 0;
    if (now === 0) continue;
    next[file] = { ...entry, count: Math.min(now, registeredCount(entry)) };
  }
  writeFileSync(registryPath, `${JSON.stringify(next, null, 2)}\n`, 'utf8');
  for (const key of Object.keys(registry)) delete registry[key];
  Object.assign(registry, next);
}
for (const [file, count] of smallTextCounts) {
  const allowed = registeredCount(registry[file]);
  if (count > allowed) {
    report(
      file,
      `小于正文的字号（--text-caption、--text-sm）有 ${String(count)} 处，登记的是 ${String(allowed)} 处：说明放悬停提示或改用正文字号；真要留，在 ${slash(registryRelative)} 写原因`,
    );
  }
}
if (!stagedMode) {
  for (const [file, entry] of Object.entries(registry)) {
    const now = smallTextCounts.get(file) ?? 0;
    if (now < registeredCount(entry)) {
      report(
        file,
        `小字已减到 ${String(now)} 处，登记还是 ${String(registeredCount(entry))} 处：跑 node scripts/check-tokens.mjs --重记小字 把登记改小`,
      );
    }
  }
}

if (problems.length > 0) {
  console.error(problems.join('\n'));
  process.exit(1);
}
