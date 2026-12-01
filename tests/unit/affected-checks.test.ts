import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  e2eUnitOf,
  needsFullUnit,
  readDeclarations,
  selectE2e,
} from '../../scripts/affected-checks.mjs';

const repoRoot = fileURLToPath(new URL('../..', import.meta.url));
const declarations = new Map<string, readonly string[] | '全部'>([
  ['tests/e2e/task-center.spec.ts', ['plugins/task-board', 'plugins/dispatch']],
  ['tests/e2e/reading.spec.ts', ['apps/ui/src/components/reading']],
  ['tests/e2e/smoke.spec.ts', '全部'],
]);

describe('出发布只跑受影响的测试', () => {
  it('改动按块归类：文档和单测不碰端到端，人人都用的全跑，插件和界面分块按登记', () => {
    expect(e2eUnitOf('docs/代码结构/README.md')).toBe('none');
    expect(e2eUnitOf('plugins/task-board/client/ui/TaskBoard.test.ts')).toBe('none');
    expect(e2eUnitOf('plugins/task-board/state.mjs')).toBe('plugins/task-board');
    expect(e2eUnitOf('plugins/chat/server/index.mjs')).toBe('all');
    expect(e2eUnitOf('apps/ui/src/components/reading/Reader.tsx')).toBe(
      'apps/ui/src/components/reading',
    );
    expect(e2eUnitOf('apps/ui/src/components/PluginFrame.tsx')).toBe('all');
    expect(e2eUnitOf('apps/shell/main.ts')).toBe('all');
    expect(e2eUnitOf('没见过的/文件.txt')).toBe('all');
  });

  it('只改一个插件：跑登记了它的和冒烟组，登记「全部」但不在冒烟组的不跑', () => {
    const picked = selectE2e(['plugins/task-board/state.mjs'], declarations);
    expect(picked.all).toBe(false);
    expect(picked.specs).toContain('tests/e2e/task-center.spec.ts');
    expect(picked.specs).not.toContain('tests/e2e/smoke.spec.ts');
  });

  it('改了测试文件本身就跑它；只改文档一条都不跑；改到外壳只跑冒烟组', () => {
    expect(selectE2e(['tests/e2e/reading.spec.ts'], declarations).specs).toContain(
      'tests/e2e/reading.spec.ts',
    );
    expect(selectE2e(['README.md'], declarations)).toEqual({ all: false, specs: [] });
    // 改到外壳也不全跑：本机只跑冒烟组，全量在 GitHub 上跑。
    const core = selectE2e(['apps/shell/main.ts', 'README.md'], declarations);
    expect(core.all).toBe(false);
    expect(core.specs).not.toContain('tests/e2e/reading.spec.ts');
  });

  it('改到配置、脚本、清单这类单测不靠 import 读到的，单测全跑', () => {
    expect(needsFullUnit(['scripts/build-release.mjs'])).toBe(true);
    expect(needsFullUnit(['package.json'])).toBe(true);
    expect(needsFullUnit(['plugins/task-board/state.mjs'])).toBe(false);
  });

  it('仓库里每份端到端都登记了覆盖，登记的路径都在', () => {
    const { declarations: real, problems } = readDeclarations(repoRoot);
    expect(problems).toEqual([]);
    expect(real.size).toBeGreaterThan(0);
  });
});
