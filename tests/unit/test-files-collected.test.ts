import { readFileSync, readdirSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import config from '../../config/vitest.config';

const root = fileURLToPath(new URL('../../', import.meta.url));
const SKIP = new Set(['node_modules', 'dist', '.git', '参考源码', 'coverage']);

function testFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    // 「apps/风/技能」里指回本机记忆仓库的技能是链接，不是本仓库的源码，链接不跟进去
    // （同 scripts/check-private-paths.mjs）；风自带的「改风」是真文件夹，照收。
    if (entry.isSymbolicLink()) return [];
    if (SKIP.has(entry.name)) return [];
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return testFiles(path);
    return /\.test\.[cm]?[jt]sx?$/.test(entry.name)
      ? [relative(root, path).split(sep).join('/')]
      : [];
  });
}

/** 自带 node --test 跑法的测试（文件头写明跑法）由 node 跑，不经 vitest，不用往 include 里加。 */
function runsUnderNodeTest(file: string): boolean {
  return /(?:from\s+['"]node:test['"]|require\(\s*['"]node:test['"]\s*\))/u.test(
    readFileSync(join(root, file), 'utf8'),
  );
}

/** vitest 的 include 只用到 ** 和 * 两种写法，照它们换成正则。 */
function globToRegExp(glob: string): RegExp {
  const pattern = glob
    .split('**/')
    .map((part) =>
      part
        .split('*')
        .map((piece) => piece.replace(/[.+?^${}()|[\]\\]/g, '\\$&'))
        .join('[^/]*'),
    )
    .join('(?:.*/)?');
  return new RegExp('^' + pattern + '$');
}

// 2026-11-27 查出 plugins/acp-driver/checkpoint.test.ts 一直没被收进来：include 只认 plugins/*/client/ui，
// 改了检查点的还原规则，这份单测红了也没人知道。
describe('单测文件都在 vitest 的收录范围里', () => {
  it('仓库里每份 *.test.* 都能被 include 认出来', () => {
    const include = (config.test?.include ?? []).map(globToRegExp);
    const files = ['apps', 'packages', 'plugins', 'tests', 'tools', 'scripts']
      .flatMap((dir) => testFiles(join(root, dir)))
      .filter((file) => !file.startsWith('tests/e2e/'));
    expect(files.length).toBeGreaterThan(100);
    const uncollected = files.filter(
      (file) => !include.some((pattern) => pattern.test(file)) && !runsUnderNodeTest(file),
    );
    expect(uncollected).toEqual([]);
  });
});
