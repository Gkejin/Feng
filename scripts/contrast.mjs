/**
 * 量界面令牌的对比度：文字对底色不低于 4.5:1，控件边框和图形不低于 3:1（WCAG 2.2 的 1.4.3 与 1.4.11）。
 *
 * 用法：node scripts/contrast.mjs [主题包] [light|dark]，主题包是 eye-care、paper、ink，默认 eye-care light。
 * 打印每一对的比值；有不达标的，退出码 1。配对表写的是界面里真会碰到一起的前景和底色，
 * 新加一种「字放在什么底上」的用法，先在这里加一行再用。单测 tests/unit/o2-contrast.test.ts 守三套主题的浅色和深色。
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

/** 每套主题一个文件，浅色块在前、深色块在后，块里是这套主题的全部颜色令牌。 */
export function themeFile(packageId) {
  return fileURLToPath(new URL(`../apps/ui/src/styles/themes/${packageId}.css`, import.meta.url));
}

const TEXT_MIN = 4.5;
const GRAPHIC_MIN = 3;

const ALL_SURFACES = [
  'c-canvas',
  'c-surface',
  'c-surface-raised',
  'c-surface-secondary',
  'c-surface-sunken',
  'c-code-bg',
  'c-surface-hover',
  'c-surface-selected',
  'c-accent-soft',
  'c-danger-soft',
  'c-success-soft',
  'c-warning-soft',
  'c-info-soft',
];
const PLAIN_SURFACES = ['c-canvas', 'c-surface', 'c-surface-raised'];
const MEMBERS = Array.from({ length: 8 }, (_, index) => `c-member-${index + 1}`);

function pairs(foregrounds, backgrounds, min, kind) {
  return foregrounds.flatMap((fg) => backgrounds.map((bg) => ({ fg, bg, min, kind })));
}

/** 字与底：每一行是「这种字会放在这些底上」。 */
export const PAIRS = [
  ...pairs(['c-fg', 'c-fg-muted'], ALL_SURFACES, TEXT_MIN, '文字'),
  ...pairs(['c-fg-subtle'], [...PLAIN_SURFACES, 'c-surface-hover', 'c-code-bg'], TEXT_MIN, '文字'),
  ...pairs(['c-accent-fg'], [...PLAIN_SURFACES, 'c-accent-soft'], TEXT_MIN, '文字'),
  ...pairs(['c-danger-fg'], [...PLAIN_SURFACES, 'c-danger-soft'], TEXT_MIN, '文字'),
  ...pairs(['c-success-fg'], PLAIN_SURFACES, TEXT_MIN, '文字'),
  ...pairs(['c-warning-fg'], [...PLAIN_SURFACES, 'c-warning-soft'], TEXT_MIN, '文字'),
  ...pairs(['c-info'], [...PLAIN_SURFACES, 'c-info-soft'], TEXT_MIN, '文字'),
  ...pairs(MEMBERS, PLAIN_SURFACES, TEXT_MIN, '文字'),
  ...pairs(
    ['c-fg-on-solid'],
    ['c-accent', 'c-accent-hover', 'c-danger', 'c-danger-hover', 'c-success', 'c-info', ...MEMBERS],
    TEXT_MIN,
    '文字',
  ),
  ...pairs(
    ['c-border'],
    [...PLAIN_SURFACES, 'c-surface-secondary', 'c-accent-soft'],
    GRAPHIC_MIN,
    '边框',
  ),
  ...pairs(
    ['c-focus-ring', 'c-accent', 'c-danger', 'c-success', 'c-info', 'c-warning'],
    PLAIN_SURFACES,
    GRAPHIC_MIN,
    '图形',
  ),
];

/** 取出某套主题块里的 --名字: 值，var() 引用就地展开。 */
export function readTheme(cssText, theme = 'light') {
  const marker = `[data-theme='${theme}']`;
  const start = cssText.indexOf(marker);
  if (start < 0) {
    throw new Error(`令牌文件里没有 ${theme} 主题块`);
  }
  const open = cssText.indexOf('{', start);
  const close = cssText.indexOf('}', open);
  const block = cssText.slice(open + 1, close);
  const raw = new Map();
  for (const match of block.matchAll(/--([\w-]+)\s*:\s*([^;]+);/g)) {
    raw.set(match[1], match[2].trim());
  }
  const resolve = (name, depth = 0) => {
    const value = raw.get(name);
    if (value === undefined || depth > 8) {
      return undefined;
    }
    const ref = /^var\(--([\w-]+)\)$/.exec(value);
    return ref === null ? value : resolve(ref[1], depth + 1);
  };
  return new Map([...raw.keys()].map((name) => [name, resolve(name)]));
}

function channel(value) {
  const unit = value / 255;
  return unit <= 0.04045 ? unit / 12.92 : ((unit + 0.055) / 1.055) ** 2.4;
}

function luminance(hex) {
  const digits = /^#([0-9a-f]{6})$/i.exec(hex)?.[1];
  if (digits === undefined) {
    throw new Error(`不是六位十六进制颜色：${hex}`);
  }
  const [red, green, blue] = [0, 2, 4].map((at) => channel(parseInt(digits.slice(at, at + 2), 16)));
  return 0.2126 * red + 0.7152 * green + 0.0722 * blue;
}

export function contrastRatio(left, right) {
  const [light, dark] = [luminance(left), luminance(right)].sort((a, b) => b - a);
  return (light + 0.05) / (dark + 0.05);
}

/** 按配对表量一遍；缺令牌也算不达标，免得改名后悄悄漏量。 */
export function checkTheme(cssText, theme = 'light') {
  const tokens = readTheme(cssText, theme);
  const rows = PAIRS.map((pair) => {
    const fg = tokens.get(pair.fg);
    const bg = tokens.get(pair.bg);
    if (fg === undefined || bg === undefined) {
      return { ...pair, ratio: 0, ok: false, note: '令牌缺失' };
    }
    const ratio = contrastRatio(fg, bg);
    return { ...pair, ratio, ok: ratio >= pair.min };
  });
  return { rows, failures: rows.filter((row) => !row.ok) };
}

function main() {
  const args = process.argv.slice(2);
  const theme = args.includes('dark') ? 'dark' : 'light';
  const packageId = args.find((arg) => arg !== 'dark' && arg !== 'light') ?? 'eye-care';
  const { rows, failures } = checkTheme(readFileSync(themeFile(packageId), 'utf8'), theme);
  for (const row of rows) {
    const mark = row.ok ? '达标' : '不达标';
    console.log(
      `${mark}\t${row.kind}\t${row.fg} 在 ${row.bg} 上\t${row.ratio.toFixed(2)}（至少 ${row.min}）${row.note ?? ''}`,
    );
  }
  console.log(
    `${packageId} ${theme === 'dark' ? '深色' : '浅色'}：量了 ${rows.length} 对，不达标 ${failures.length} 对`,
  );
  process.exitCode = failures.length === 0 ? 0 : 1;
}

if (process.argv[1] !== undefined && fileURLToPath(import.meta.url) === process.argv[1]) {
  main();
}
