import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  errorFilesOf,
  failedTestFilesOf,
  selectChecks,
  typecheckProjects,
  worktreeOf,
} from '../../scripts/merge-check.mjs';

const ids = (files: readonly string[]): string[] => selectChecks(files).map((check) => check.id);

describe('合并前检查', () => {
  it('工程清单照 package.json 的 typecheck 取，带上 preload 那份', () => {
    const pkg = JSON.parse(readFileSync('package.json', 'utf8')) as {
      scripts: { typecheck: string; 合并前检查: string };
    };
    const projects = typecheckProjects(pkg.scripts.typecheck);
    expect(projects).toContain('tsconfig.json');
    expect(projects).toContain('apps/shell/tsconfig.preload.json');
    expect(pkg.scripts['合并前检查']).toContain('scripts/merge-check.mjs');
  });

  it('按改到的文件挑要跑的几项', () => {
    expect(ids(['apps/ui/src/a.tsx'])).toEqual(['typecheck', 'tokens', 'code-docs', 'units']);
    expect(ids(['plugins/x/index.mjs'])).toEqual(['code-docs', 'units']);
    expect(ids(['plugins/x/ui.css'])).toEqual(['stylelint', 'tokens', 'code-docs']);
    expect(ids(['docs/功能/x.json'])).toEqual(['code-docs', 'feature-docs']);
    expect(ids(['tests/e2e/a.spec.ts'])).toEqual(['typecheck', 'feature-docs', 'e2e-cover']);
    expect(ids(['scripts/a.mjs'])).toEqual(['units']);
    expect(ids(['docs/诊断/a.md'])).toEqual([]);
  });

  it('vitest 配置文件不传给 related：传了 vitest 会重跑全部单测', () => {
    const checks = selectChecks(['vitest.config.ts', 'scripts/a.mjs']);
    expect(checks.find((check) => check.id === 'units')?.files).toEqual(['scripts/a.mjs']);
  });

  it('删掉的文件只当触发条件，不传给工具', () => {
    const checks = selectChecks(['apps/ui/src/old.ts', 'apps/ui/src/a.ts'], ['apps/ui/src/a.ts']);
    expect(checks.find((check) => check.id === 'units')?.files).toEqual(['apps/ui/src/a.ts']);
  });

  it('找分支检出在哪份工作副本', () => {
    const porcelain = [
      'worktree D:/r/Feng',
      'HEAD 1',
      'branch refs/heads/main',
      '',
      'worktree D:/r/Feng-x',
      'HEAD 2',
      'branch refs/heads/fix/x',
      '',
      'worktree D:/r/tmp',
      'HEAD 3',
      'detached',
    ].join('\n');
    expect(worktreeOf(porcelain, 'fix/x')).toBe('D:/r/Feng-x');
    expect(worktreeOf(porcelain, 'fix/none')).toBeNull();
  });

  it('从输出认出报错文件和没过的测试文件', () => {
    expect(
      errorFilesOf('apps\\ui\\src\\a.ts(3,5): error TS2322: x\nplugins/b.tsx(1,1): error TS1: y'),
    ).toEqual(['apps/ui/src/a.ts', 'plugins/b.tsx']);
    expect(
      failedTestFilesOf(' FAIL  tests/unit/a.test.ts > 某条\n ✓ tests/unit/b.test.ts'),
    ).toEqual(['tests/unit/a.test.ts']);
  });
});
