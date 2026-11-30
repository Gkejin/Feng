import { readdirSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import config from '../../config/vitest.config';

const root = fileURLToPath(new URL('../../', import.meta.url));
const SKIP = new Set(['node_modules', 'dist', '.git', '参考源码', 'coverage']);

function testFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    if (SKIP.has(name)) return [];
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return testFiles(path);
    return /\.test\.[cm]?[jt]sx?$/.test(name) ? [relative(root, path).split(sep).join('/')] : [];
  });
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
    expect(files.filter((file) => !include.some((pattern) => pattern.test(file)))).toEqual([]);
  });
});
