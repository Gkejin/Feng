import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  e2eUnitOf,
  needsFullUnit,
  needsLeakCheck,
  planTestBuildChecks,
  planTestBuildUnitCommand,
  readDeclarations,
  selectE2e,
  selectEslintFiles,
  selectPrettierFiles,
  selectTestBuildE2e,
  selectTsconfigs,
  selectUnitTargets,
  SMOKE_E2E,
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

  it('改到配置、脚本、清单这类单测不靠 import 读到的单测全跑，但 pnpm-lock.yaml 不再拉回全量', () => {
    expect(needsFullUnit(['scripts/build-release.mjs'])).toBe(true);
    expect(needsFullUnit(['package.json'])).toBe(true);
    expect(needsFullUnit(['pnpm-lock.yaml'])).toBe(false);
    expect(needsFullUnit(['pnpm-lock.yaml', 'plugins/task-board/state.mjs'])).toBe(false);
    expect(needsFullUnit(['plugins/task-board/state.mjs'])).toBe(false);
  });

  it('仓库里每份端到端都登记了覆盖，登记的路径都在', () => {
    const { declarations: real, problems } = readDeclarations(repoRoot);
    expect(problems).toEqual([]);
    expect(real.size).toBeGreaterThan(0);
  });
});

describe('测试版轻量增量检查（--测试版）', () => {
  it('eslint 与 prettier 文件列表精准只含变动且现存的受管文件，排除已删、文档、锁文件与忽略目录', () => {
    const existing = new Set([
      'apps/base/src/a.ts',
      'apps/ui/src/App.tsx',
      'apps/ui/src/lib/utils.ts',
      'apps/ui/src/styles/app.css',
      'scripts/affected-checks.mjs',
      'packages/store/hash.cjs',
      'plugins/gemini-bridge/extension/src/content.js',
      'vendor/cordis/cordis/src/index.ts',
      'AGENTS.md',
      'pnpm-lock.yaml',
    ]);
    const changed = [
      ...existing,
      'apps/base/src/deleted.ts',
      'apps/shell/dist/main.js',
      'docs/说明.md',
    ];
    const opts = { exists: (file: string) => existing.has(file) };

    expect(selectEslintFiles(changed, opts)).toEqual([
      'apps/base/src/a.ts',
      'apps/ui/src/App.tsx',
      'packages/store/hash.cjs',
      'scripts/affected-checks.mjs',
    ]);

    expect(selectPrettierFiles(changed, opts)).toEqual([
      'apps/base/src/a.ts',
      'apps/ui/src/App.tsx',
      'apps/ui/src/lib/utils.ts',
      'apps/ui/src/styles/app.css',
      'packages/store/hash.cjs',
      'scripts/affected-checks.mjs',
    ]);
  });

  it('tsconfig 列表精准只含变动涉及的包/应用，改 tests/ 或 *.test.ts 加跑根 tsconfig.json，无 TS/JS 改动直接跳过', () => {
    const opts = { root: repoRoot };

    expect(selectTsconfigs(['AGENTS.md', 'docs/a.md', 'pnpm-lock.yaml'], opts)).toEqual([]);
    expect(selectTsconfigs(['apps/ui/src/styles/tokens.css', 'package.json'], opts)).toEqual([]);
    expect(selectTsconfigs(['scripts/affected-checks.mjs'], opts)).toEqual([]);

    expect(selectTsconfigs(['apps/base/src/kernel/host.ts'], opts)).toEqual([
      'apps/base/tsconfig.json',
    ]);
    expect(selectTsconfigs(['apps/风/src/index.ts'], opts)).toEqual(['apps/风/tsconfig.json']);
    expect(selectTsconfigs(['packages/contracts/src/events.ts'], opts)).toEqual([
      'packages/contracts/tsconfig.json',
    ]);
    expect(selectTsconfigs(['apps/shell/preload.ts'], opts)).toEqual([
      'apps/shell/tsconfig.preload.json',
    ]);
    expect(selectTsconfigs(['plugins/chat/client/ui/Chat.tsx'], opts)).toEqual([
      'plugins/tsconfig.json',
    ]);
    expect(selectTsconfigs(['plugins/task-board/client/ui/Board.tsx'], opts)).toEqual([
      'plugins/task-board/tsconfig.json',
      'plugins/tsconfig.json',
    ]);
    expect(selectTsconfigs(['apps/base/src/kernel/host.test.ts'], opts)).toEqual(['tsconfig.json']);
    expect(selectTsconfigs(['tests/unit/affected-checks.test.ts'], opts)).toEqual([
      'tsconfig.json',
    ]);

    expect(
      selectTsconfigs(
        [
          'apps/base/src/kernel/host.ts',
          'apps/风/src/index.ts',
          'packages/contracts/src/events.ts',
          'tests/unit/affected-checks.test.ts',
        ],
        opts,
      ),
    ).toEqual([
      'apps/base/tsconfig.json',
      'apps/风/tsconfig.json',
      'packages/contracts/tsconfig.json',
      'tsconfig.json',
    ]);
  });

  it('增量单测目标在纯文档和锁文件改动时返回空，有代码改动时只保留现存源码与单测文件', () => {
    const existing = new Set([
      'AGENTS.md',
      'docs/架构.md',
      'pnpm-lock.yaml',
      'tests/e2e/layout.spec.ts',
      'scripts/affected-checks.mjs',
      'tests/unit/affected-checks.test.ts',
    ]);
    const opts = { exists: (file: string) => existing.has(file) };

    expect(
      selectUnitTargets(
        ['AGENTS.md', 'docs/架构.md', 'pnpm-lock.yaml', 'tests/e2e/layout.spec.ts'],
        opts,
      ),
    ).toEqual([]);

    expect(
      selectUnitTargets(
        [
          'AGENTS.md',
          'pnpm-lock.yaml',
          'scripts/affected-checks.mjs',
          'tests/unit/affected-checks.test.ts',
          'apps/base/src/deleted.ts',
        ],
        opts,
      ),
    ).toEqual(['scripts/affected-checks.mjs', 'tests/unit/affected-checks.test.ts']);
  });

  it('测试版端到端只在界面、外壳、核心插件改动时跑最小冒烟子集；纯文档、单测、脚本、锁文件不跑', () => {
    expect(selectTestBuildE2e(['AGENTS.md', 'docs/a.md', 'pnpm-lock.yaml'])).toEqual([]);
    expect(
      selectTestBuildE2e(['tests/unit/affected-checks.test.ts', 'scripts/affected-checks.mjs']),
    ).toEqual([]);
    expect(selectTestBuildE2e(['scripts/build-release.mjs', 'package.json'])).toEqual([]);
    expect(selectTestBuildE2e(['plugins/task-board/server/state.mjs'])).toEqual([]);
    expect(selectTestBuildE2e(['apps/风/src/index.ts'])).toEqual([]);

    const expectedSmoke = [...SMOKE_E2E].sort();
    expect(selectTestBuildE2e(['apps/ui/src/App.tsx'])).toEqual(expectedSmoke);
    expect(selectTestBuildE2e(['plugins/task-board/client/ui/Board.tsx'])).toEqual(expectedSmoke);
    expect(selectTestBuildE2e(['apps/shell/main.ts'])).toEqual(expectedSmoke);
    expect(selectTestBuildE2e(['plugins/chat/server/index.mjs'])).toEqual(expectedSmoke);
    expect(selectTestBuildE2e(['tests/e2e/reading.spec.ts'])).toEqual([
      'tests/e2e/reading.spec.ts',
    ]);
  });

  it('planTestBuildChecks 汇总全链路计划：纯文档与锁文件全部跳过，脚本加单测只查变动部分', () => {
    const docAndLock = planTestBuildChecks(['AGENTS.md', 'docs/a.md', 'pnpm-lock.yaml'], {
      root: repoRoot,
    });
    expect(docAndLock).toEqual({
      eslintFiles: [],
      prettierFiles: [],
      tsconfigs: [],
      unitTargets: [],
      e2eSpecs: [],
      leakCheck: false,
    });

    const scriptAndTest = planTestBuildChecks(
      ['AGENTS.md', 'scripts/affected-checks.mjs', 'tests/unit/affected-checks.test.ts'],
      { root: repoRoot },
    );
    expect(scriptAndTest).toEqual({
      eslintFiles: ['scripts/affected-checks.mjs', 'tests/unit/affected-checks.test.ts'],
      prettierFiles: ['scripts/affected-checks.mjs', 'tests/unit/affected-checks.test.ts'],
      tsconfigs: ['tsconfig.json'],
      unitTargets: ['scripts/affected-checks.mjs', 'tests/unit/affected-checks.test.ts'],
      e2eSpecs: [],
      leakCheck: false,
    });
  });

  it('needsLeakCheck：改到泄漏检查装卸的插件后端、插件宿主或检查脚本才跑，别的插件和界面不跑', () => {
    expect(needsLeakCheck(['plugins/render-run/server/index.mjs'])).toBe(true);
    expect(needsLeakCheck(['plugins\\acp-driver\\server\\index.mjs'])).toBe(true);
    expect(needsLeakCheck(['apps/base/src/kernel/host/utility-process-host.ts'])).toBe(true);
    expect(needsLeakCheck(['scripts/verify-leak.mjs'])).toBe(true);
    expect(needsLeakCheck(['plugins/render-run/client/ui/Bar.tsx'])).toBe(false);
    expect(needsLeakCheck(['plugins/gemini-bridge/server/index.mjs'])).toBe(false);
    expect(needsLeakCheck(['AGENTS.md', 'apps/ui/src/App.tsx'])).toBe(false);
  });

  it('planTestBuildUnitCommand：有基线且有代码改动走单次 --changed，纯文档跳过，无基线才回退 related', () => {
    const manyFiles = Array.from({ length: 120 }, (_, index) => `apps/base/src/file-${index}.ts`);

    expect(planTestBuildUnitCommand('abc123456789', manyFiles)).toEqual({
      mode: 'changed',
      command: 'vitest',
      args: [
        'run',
        '--config',
        'config/vitest.config.ts',
        '--changed',
        'abc123456789',
        '--coverage=false',
        '--passWithNoTests',
      ],
    });

    expect(planTestBuildUnitCommand('abc123456789', [])).toEqual({ mode: 'skip' });
    expect(planTestBuildUnitCommand(null, [])).toEqual({ mode: 'skip' });

    expect(
      planTestBuildUnitCommand(null, [
        'scripts/affected-checks.mjs',
        'tests/unit/affected-checks.test.ts',
      ]),
    ).toEqual({
      mode: 'related',
      command: 'vitest',
      files: ['scripts/affected-checks.mjs', 'tests/unit/affected-checks.test.ts'],
    });
  });
});
