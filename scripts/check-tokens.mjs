import { readFileSync, readdirSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

// 跨段检查：stylelint 只看单个声明，这里管「三套主题是否对齐、引用是否有定义、
// 业务代码里是否绕过令牌、焦点环是否被抹掉」这四件它看不见的事。
const stagedMode = process.argv[2] === '--staged';
const repoRoot = stagedMode
  ? process.cwd()
  : (process.argv[2] ?? join(dirname(fileURLToPath(import.meta.url)), '..'));
const stagedFiles = stagedMode ? process.argv.slice(3) : [];
const tokensRelative = join('apps/ui', 'src', 'styles', 'tokens.css');
const themeFiles = ['eye-care.css', 'paper.css', 'ink.css'].map((name) =>
  join('apps/ui', 'src', 'styles', 'themes', name),
);
const tokenFiles = [tokensRelative, ...themeFiles];
const scanRoots = [join('apps', 'ui', 'src'), 'plugins'];
const skipDirs = new Set(['node_modules', 'dist', 'coverage', '.git']);
const problems = [];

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

if (problems.length > 0) {
  console.error(problems.join('\n'));
  process.exit(1);
}
