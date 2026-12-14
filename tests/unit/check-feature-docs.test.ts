import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import {
  allProblems,
  featureProblems,
  readAllFeatures,
  unlistedSpecs,
} from '../../scripts/check-feature-docs.mjs';
import { removeTempDirSync } from './helpers/remove-temp-dir';

const dirs: string[] = [];

afterEach(() => {
  for (const dir of dirs.splice(0)) removeTempDirSync(dir);
});

function write(root: string, path: string, text: string): void {
  mkdirSync(join(root, path, '..'), { recursive: true });
  writeFileSync(join(root, path), text);
}

/** 一个插件 demo，一份端到端 demo.spec.ts。 */
function repo(): string {
  const root = mkdtempSync(join(tmpdir(), 'feng-feature-check-'));
  dirs.push(root);
  write(
    root,
    'plugins/demo/package.json',
    JSON.stringify({ name: '@feng/demo', fengApp: { id: 'demo' } }),
  );
  write(root, 'tests/e2e/demo.spec.ts', '// 覆盖：plugins/demo\n');
  return root;
}

const feature = (extra: Record<string, unknown> = {}) =>
  JSON.stringify({
    单元: 'plugins/demo',
    功能: [{ 功能: '做加法', 入口: '演示页', 端到端: ['demo.spec.ts'], 手测: [] }],
    要点: ['只做加法。'],
    计划: [],
    ...extra,
  });

describe('功能单一出处检查', () => {
  it('能装载的插件缺功能文件就报', () => {
    expect(featureProblems(repo())).toEqual(['plugins/demo：缺 docs/功能/demo.json']);
  });

  it('功能条目缺入口、端到端指向不存在的文件都报', () => {
    const root = repo();
    write(
      root,
      'docs/功能/demo.json',
      feature({ 功能: [{ 功能: '做加法', 端到端: ['没有.spec.ts'], 手测: [] }] }),
    );
    expect(featureProblems(root)).toEqual([
      'docs/功能/demo.json 第 1 条功能：缺「入口」',
      'docs/功能/demo.json 第 1 条功能：端到端 没有.spec.ts 不在 tests/e2e/ 里',
    ]);
  });

  it('新写的端到端没挂到任何功能上就报，挂上就过', () => {
    const root = repo();
    write(root, 'docs/功能/demo.json', feature({ 功能: [] }));
    expect(unlistedSpecs(root)).toEqual([
      'tests/e2e/demo.spec.ts：没挂到 docs/功能/ 的任何一条功能上，先登记它测的功能',
    ]);
    write(root, 'docs/功能/demo.json', feature());
    expect(unlistedSpecs(root)).toEqual([]);
    expect(readAllFeatures(root)).toEqual([
      { 功能: '做加法', 入口: '演示页', 端到端: ['demo.spec.ts'], 手测: [], 单元: 'plugins/demo' },
    ]);
  });

  it('功能文件对不上单元就报', () => {
    const root = repo();
    write(root, 'docs/功能/demo.json', feature());
    write(root, 'docs/功能/ghost.json', feature({ 单元: 'plugins/ghost' }));
    expect(featureProblems(root)).toEqual([
      'docs/功能/ghost.json：对不上任何单元（apps/packages/plugins/tools 下的文件夹名）',
    ]);
  });

  it('仓库本身现在全过', () => {
    const repoRoot = fileURLToPath(new URL('../..', import.meta.url));
    expect(allProblems(repoRoot)).toEqual([]);
  });
});
