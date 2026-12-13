import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));
const SKIP_DIRS = new Set(['node_modules', 'dist', 'sessions', '运行数据', '.cache', '技能']);

/** 全局用例时限，以 config/vitest.config.ts 里写的为准。 */
function globalTimeout(): number {
  const config = readFileSync(join(ROOT, 'config', 'vitest.config.ts'), 'utf8');
  const match = /testTimeout:\s*([0-9_]+)/u.exec(config);
  if (match === null) throw new Error('config/vitest.config.ts 里没找到 testTimeout');
  return Number(match[1]!.replaceAll('_', ''));
}

function testFiles(relative: string, found: string[] = []): string[] {
  for (const entry of readdirSync(join(ROOT, relative), { withFileTypes: true })) {
    const path = `${relative}/${entry.name}`;
    if (entry.isDirectory()) {
      if (!SKIP_DIRS.has(entry.name)) testFiles(path, found);
    } else if (entry.isFile() && entry.name.endsWith('.test.ts')) {
      found.push(path);
    }
  }
  return found;
}

// 全局时限是按忙机放宽过的：起子进程、读整仓的用例硬盘忙时要好几秒。用例自己再写一个更短的，
// 就把这份余量收回去了，偶发超时（2026-11-28 去掉 16 处）。真要卡更紧的，写在被测代码的超时参数上，别卡用例。
describe('单测时限', () => {
  it('用例和分组不另写比全局还短的时限', () => {
    const limit = globalTimeout();
    const short: string[] = [];
    for (const file of ['apps', 'packages', 'plugins', 'tests/unit'].flatMap((top) =>
      testFiles(top),
    )) {
      readFileSync(join(ROOT, file), 'utf8')
        .split(/\r?\n/u)
        .forEach((line, index) => {
          const value =
            /^( {2})?\}, ([0-9_]+)\);$/u.exec(line)?.[2] ??
            /^describe\(.*\{ timeout: ([0-9_]+) \}/u.exec(line)?.[1];
          const ms = value === undefined ? Number.NaN : Number(value.replaceAll('_', ''));
          // 不到 1 秒的不是用例时限，是用例里夹具代码的定时器（例如插件源码里的 setInterval）。
          if (ms >= 1000 && ms < limit) {
            short.push(`${file}:${index + 1} 写了 ${value}`);
          }
        });
    }
    expect(short, `全局时限 ${limit} 毫秒`).toEqual([]);
  });
});
