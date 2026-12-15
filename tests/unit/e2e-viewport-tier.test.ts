/**
 * 端到端设视口宽度别落进中档（1024–1279）：那一档右栏收成抽屉，右栏里的按钮点不到。
 * 测宽屏布局要设 1440；设 1280 时页面实际只有 1266，也会掉进中档（AGENTS.md「端到端测宽屏布局」那条）。
 * 本来就测中档的用例统一设 1024（档位下沿，20 多份端到端都这么写），1024 不报；1025–1279 这种「看着像宽屏、
 * 其实在中档」的宽度报错。截图文件（文件名带 shot、或用 prepareShot 定宽）不在这里查，由视觉基线管；
 * 别的确要用 1024 以外中档宽度的登记在 MID_TIER_ALLOWED 里，写明为什么、几处；同一文件多出一处照样报。
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const repoRoot = fileURLToPath(new URL('../..', import.meta.url));
const e2eDir = join(repoRoot, 'tests', 'e2e');
// 1024 是测中档的标准值，从它往上一格算起。
const MID_MIN = 1025;
const MID_MAX = 1279;

/** 本来就测中档的：文件 → 允许几处、为什么。 */
const MID_TIER_ALLOWED: Record<string, { count: number; why: string }> = {
  'm11-memory.spec.ts': { count: 1, why: '中档容量、改动、全文搜索收进右缘抽屉，取档位中间值' },
};

interface ViewportHit {
  readonly line: number;
  readonly width: number;
}

/** 一份端到端源码里落进中档的视口宽度：字面数、同文件常量、for (const width of [..]) 的字面数组。 */
function midTierViewports(source: string): ViewportHit[] {
  const lines = source.split('\n');
  const constNumber = new Map<string, number>();
  const constWidth = new Map<string, number>();
  for (const line of lines) {
    const num = /\bconst\s+(\w+)\s*=\s*(\d+)\s*;/u.exec(line);
    if (num) constNumber.set(num[1]!, Number(num[2]));
    const obj = /\bconst\s+(\w+)\s*=\s*\{\s*width:\s*(\d+)/u.exec(line);
    if (obj) constWidth.set(obj[1]!, Number(obj[2]));
  }
  const hits: ViewportHit[] = [];
  const inMid = (width: number) => width >= MID_MIN && width <= MID_MAX;
  lines.forEach((line, index) => {
    const widths: number[] = [];
    const literal = /setViewportSize\(\{\s*width:\s*(\w+)/u.exec(line);
    if (literal) {
      const value = /^\d+$/u.test(literal[1]!) ? Number(literal[1]) : constNumber.get(literal[1]!);
      if (value !== undefined) widths.push(value);
    }
    const named = /setViewportSize\((\w+)\)/u.exec(line);
    if (named && constWidth.has(named[1]!)) widths.push(constWidth.get(named[1]!)!);
    const loop = /for\s*\(\s*const\s+width\s+of\s+\[([\d\s,]+)\]/u.exec(line);
    if (loop) widths.push(...loop[1]!.split(',').map((x) => Number(x.trim())));
    for (const width of widths.filter(inMid)) hits.push({ line: index + 1, width });
  });
  return hits;
}

/** 截图文件：宽度跟着视觉基线的档位走，不在这里查。 */
function isShotSpec(name: string, source: string): boolean {
  return /shot/iu.test(name) || /\bprepareShot\(/u.test(source);
}

function specFiles(): string[] {
  return readdirSync(e2eDir).filter((name) => /\.(spec|setup)\.ts$/u.test(name));
}

describe('端到端视口宽度不落进中档（1024–1279）', () => {
  it('认得字面数、常量和循环数组，截图档位的变量宽度不算', () => {
    const source = [
      'const W = 1100;',
      'const VIEWPORT = { width: 1200, height: 800 } as const;',
      'await page.setViewportSize({ width: 1024, height: 800 });',
      'await page.setViewportSize({ width: W, height: 800 });',
      'await page.setViewportSize(VIEWPORT);',
      'for (const width of [1440, 1279]) {',
      'await page.setViewportSize({ width: 1440, height: 800 });',
      'await page.setViewportSize({ width, height: 920 });',
      'await page.setViewportSize({ width: 700, height: 800 });',
    ].join('\n');
    expect(midTierViewports(source)).toEqual([
      { line: 4, width: 1100 },
      { line: 5, width: 1200 },
      { line: 6, width: 1279 },
    ]);
  });

  it('端到端源码里没有登记以外的中档宽度', () => {
    const problems: string[] = [];
    for (const name of specFiles()) {
      const source = readFileSync(join(e2eDir, name), 'utf8');
      if (isShotSpec(name, source)) continue;
      const hits = midTierViewports(source);
      const allowed = MID_TIER_ALLOWED[name]?.count ?? 0;
      if (hits.length > allowed) {
        problems.push(
          `tests/e2e/${name}：` +
            hits.map((hit) => `第 ${hit.line} 行宽 ${hit.width}`).join('、') +
            `（登记了 ${allowed} 处）。测宽屏设 1440；测中档设 1024，别的宽度在 MID_TIER_ALLOWED 登记原因`,
        );
      }
    }
    expect(problems).toEqual([]);
  });

  it('登记的例外都还在用，没用了就删掉登记', () => {
    const stale: string[] = [];
    for (const [name, { count }] of Object.entries(MID_TIER_ALLOWED)) {
      let hits: number;
      try {
        hits = midTierViewports(readFileSync(join(e2eDir, name), 'utf8')).length;
      } catch {
        hits = 0;
      }
      if (hits < count) stale.push(`${name}：登记 ${count} 处，实际 ${hits} 处`);
    }
    expect(stale).toEqual([]);
  });
});
