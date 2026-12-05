import { describe, expect, it } from 'vitest';

/** 脚本对外这两件事：一个文件该跑哪里，一批文件合起来跑哪些。 */
interface PreCommitTests {
  unitTargetOf: (file: string, hasTest?: (file: string) => boolean) => string;
  planUnitRun: (
    changed: readonly string[],
    hasTest?: (file: string) => boolean,
  ) => { full: boolean; targets: string[] };
}

// 仓库里能被单测 import 的 .mjs 脚本靠同名 .d.mts 出类型；这份不另加声明文件，就地按 PreCommitTests 用它。
// @ts-expect-error 脚本是 .mjs、没有声明文件，按下面的 PreCommitTests 用它
const api = (await import('../../scripts/pre-commit-tests.mjs')) as unknown as PreCommitTests;
const { planUnitRun, unitTargetOf } = api;

/** 假装的 tests/unit 目录：只有列出来的这几份算有单测。 */
const only =
  (...files: string[]) =>
  (file: string) =>
    files.includes(file);

/** 一份单测都还没有的仓库。 */
const noTest = () => false;

describe('提交前按暂存的文件跑碰到的单测', () => {
  it('插件、应用、包按所在单元跑那个目录', () => {
    expect(unitTargetOf('plugins/task-board/state.mjs')).toBe('plugins/task-board');
    expect(unitTargetOf('plugins/chat/server/index.mjs')).toBe('plugins/chat');
    expect(unitTargetOf('apps/ui/src/components/reading/Reader.tsx')).toBe('apps/ui');
    expect(unitTargetOf('apps/shell/src/main.ts')).toBe('apps/shell');
    expect(unitTargetOf('packages/store/src/index.ts')).toBe('packages/store');
    // 单元根下的说明不属于哪个插件，不用跑。
    expect(unitTargetOf('plugins/README.md')).toBe('none');
  });

  it('tests/unit 下的测试文件直接跑它自己，共用的 helpers 改了就全跑', () => {
    expect(unitTargetOf('tests/unit/affected-checks.test.ts')).toBe(
      'tests/unit/affected-checks.test.ts',
    );
    expect(unitTargetOf('tests/unit/helpers/临时目录.ts')).toBe('full');
    expect(unitTargetOf('tests/unit/global-setup.ts')).toBe('full');
  });

  it('scripts 下按名字找同名单测，仓库里没对应的就不跑', () => {
    expect(
      unitTargetOf('scripts/affected-checks.mjs', only('tests/unit/affected-checks.test.ts')),
    ).toBe('tests/unit/affected-checks.test.ts');
    expect(unitTargetOf('scripts/check-copy.mjs', only('tests/unit/check-copy.test.ts'))).toBe(
      'tests/unit/check-copy.test.ts',
    );
    expect(unitTargetOf('scripts/没写单测的.mjs', noTest)).toBe('none');
  });

  it('只有 config、package.json、pnpm-lock.yaml 才全跑，文档和端到端一条都不跑', () => {
    expect(unitTargetOf('config/vitest.config.ts')).toBe('full');
    expect(unitTargetOf('package.json')).toBe('full');
    expect(unitTargetOf('pnpm-lock.yaml')).toBe('full');
    expect(unitTargetOf('docs/代码结构/README.md')).toBe('none');
    expect(unitTargetOf('tests/e2e/layout.spec.ts')).toBe('none');
    expect(unitTargetOf('.githooks/pre-commit')).toBe('none');
  });

  it('一次提交里碰到几处就跑几处，去重后按路径排好', () => {
    expect(
      planUnitRun(
        ['plugins/chat/server/index.mjs', 'plugins/chat/client/a.tsx', 'docs/说明.md'],
        noTest,
      ),
    ).toEqual({ full: false, targets: ['plugins/chat'] });
    expect(
      planUnitRun(['packages/store/src/index.ts', 'plugins/chat/server/x.mjs'], noTest),
    ).toEqual({
      full: false,
      targets: ['packages/store', 'plugins/chat'],
    });
    // 碰到配置就全跑，别的不再单列。
    expect(planUnitRun(['plugins/chat/server/x.mjs', 'package.json'], noTest)).toEqual({
      full: true,
      targets: [],
    });
    // 只有文档：什么都不跑。
    expect(planUnitRun(['README.md', 'docs/代码结构/关键.md'], noTest)).toEqual({
      full: false,
      targets: [],
    });
  });

  it('仓库里这个脚本自己也有同名单测', () => {
    expect(unitTargetOf('scripts/pre-commit-tests.mjs')).toBe(
      'tests/unit/pre-commit-tests.test.ts',
    );
  });

  it('lint-staged 配置只跑它自己的单测，不把全仓单测拉起来', () => {
    expect(unitTargetOf('config/lint-staged.config.mjs')).toBe(
      'tests/unit/pre-commit-tests.test.ts',
    );
    expect(planUnitRun(['config/lint-staged.config.mjs'], noTest)).toEqual({
      full: false,
      targets: ['tests/unit/pre-commit-tests.test.ts'],
    });
    // 同一次提交里还有别的 config：那份触发全跑，就按全跑算。
    expect(
      planUnitRun(['config/lint-staged.config.mjs', 'config/vitest.config.ts'], noTest),
    ).toEqual({ full: true, targets: [] });
  });
});
