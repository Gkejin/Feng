import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { pageTouchedBy } from '../../scripts/gen-code-docs.mjs';
import { blockingOf, errorFilesOf, typecheckProjects } from '../../scripts/staged-typecheck.mjs';

describe('提交钩子的增量类型检查', () => {
  it('工程清单照 package.json 的 typecheck 取，带上 preload 那份', () => {
    const pkg = JSON.parse(readFileSync('package.json', 'utf8')) as {
      scripts: { typecheck: string };
    };
    const projects = typecheckProjects(pkg.scripts.typecheck);
    expect(projects).toContain('tsconfig.json');
    expect(projects).toContain('apps/shell/tsconfig.preload.json');
    expect(projects.length).toBeGreaterThan(10);
  });

  it('从 tsc 输出认出报错文件，反斜杠换成正斜杠', () => {
    const output = [
      'apps\\ui\\src\\a.ts(3,5): error TS2322: x',
      'plugins/b.tsx(1,1): error TS1: y',
      'apps\\ui\\src\\a.ts(9,1): error TS2322: z',
      '  后面的说明行',
    ].join('\n');
    expect(errorFilesOf(output)).toEqual(['apps/ui/src/a.ts', 'plugins/b.tsx']);
  });

  it('错在暂存的或已提交的文件上挡；只落在别人没暂存的改动里只提醒；认不出文件也挡', () => {
    const none = { staged: [], hasStagedChange: () => false, isTrackedClean: () => false };
    expect(blockingOf(['a.ts'], { ...none, staged: ['a.ts'] }).block).toBe(true);
    expect(blockingOf(['a.ts'], { ...none, isTrackedClean: () => true }).block).toBe(true);
    expect(blockingOf(['a.ts'], none)).toEqual({ block: false, warn: ['a.ts'] });
    expect(blockingOf([], none).block).toBe(true);
  });
});

describe('提交钩子的代码结构文档检查只认这次改到的页', () => {
  it('单元页看单元目录和功能文件，索引页看清单和功能文件', () => {
    expect(pageTouchedBy('插件/worktrees.md', ['plugins/worktrees/git.mjs'])).toBe(true);
    expect(pageTouchedBy('插件/worktrees.md', ['docs/功能/worktrees.json'])).toBe(true);
    expect(pageTouchedBy('插件/worktrees.md', ['docs/代码结构/插件/worktrees.md'])).toBe(true);
    expect(pageTouchedBy('插件/worktrees.md', ['plugins/worktrees-x/a.mjs'])).toBe(false);
    expect(pageTouchedBy('应用/shell.md', ['apps/shell/main.ts'])).toBe(true);
    expect(pageTouchedBy('索引.md', ['plugins/dispatch/package.json'])).toBe(true);
    expect(pageTouchedBy('索引.md', ['plugins/dispatch/index.mjs'])).toBe(false);
  });
});
