import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const root = fileURLToPath(new URL('../../', import.meta.url));

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return sources(path);
    return /\.(?:[cm]?[jt]s)$/.test(name) ? [path] : [];
  });
}

// 端到端用例的截图和产物只进用例自己的输出目录（helpers/appWindow.ts 的 shotOutputDir）。
// 2026-11-26 查出七份用例把截图写死进记忆仓库的派活回执目录，每跑一次全量就多一批图、没人清。
describe('e2e 产物不写死到仓库外', () => {
  it('用例里不出现记忆仓库交接区、派活队列这类目录', () => {
    const fixed = /Ai-Memory[\\/]+交接|派活队列/;
    const offenders = sources(join(root, 'tests', 'e2e'))
      .filter((file) => fixed.test(readFileSync(file, 'utf8')))
      .map((file) => relative(root, file));
    expect(offenders).toEqual([]);
  });

  it('用例不把临时副本写回仓库 dist', () => {
    const repoOutput = /join\(\s*repoRoot\s*,\s*['"]dist['"]/;
    const offenders = sources(join(root, 'tests', 'e2e'))
      .filter((file) => repoOutput.test(readFileSync(file, 'utf8')))
      .map((file) => relative(root, file));
    expect(offenders).toEqual([]);
  });

  // 2026-11-26 同时有四种做法：各屏自己的 *_SHOT_DIR 环境变量、CAPTURE_UI_SHOTS 等于某个屏号、往设计稿目录里直接写、shotOutputDir；
  // 一次拍全第一期要记七八个变量，往设计稿目录写的每跑一次就多一批没进库的图。
  it('截图开关只认 CAPTURE_UI_SHOTS（capturing），不另起 *_SHOT_DIR', () => {
    const own = /process\.env\[['"][A-Z0-9_]*SHOT_DIR['"]\]|CAPTURE_UI_SHOTS['"]\]\s*===/;
    const offenders = sources(join(root, 'tests', 'e2e'))
      .filter((file) => own.test(readFileSync(file, 'utf8')))
      .map((file) => relative(root, file));
    expect(offenders).toEqual([]);
  });

  it('用例不往设计稿目录里写图，挑好的由人拷过去', () => {
    const design = /join\([^)]*['"]设计稿['"]/;
    const offenders = sources(join(root, 'tests', 'e2e'))
      .filter((file) => design.test(readFileSync(file, 'utf8')))
      .map((file) => relative(root, file));
    expect(offenders).toEqual([]);
  });
});
