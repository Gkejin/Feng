import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
// @ts-expect-error 钩子配置是 .mjs、没有声明文件，下面按实际签名转成有类型再用
import * as hookConfig from '../../config/lint-staged.config.mjs';
type CopyAndStaticTests = (files: readonly string[]) => string[];
const copyAndStaticTests: CopyAndStaticTests = (
  hookConfig as unknown as { copyAndStaticTests: CopyAndStaticTests }
).copyAndStaticTests;

// lint-staged 不带 --relative 时把绝对路径交给函数任务；这里按它的实际形态拼路径。
const repoRoot = fileURLToPath(new URL('../..', import.meta.url));
const abs = (...parts: readonly string[]): string => resolve(repoRoot, ...parts);
const COPY = 'node scripts/check-copy.mjs --files';
const VITEST = 'npx vitest run --config config/vitest.config.ts';
// 三份插件静态单测扫整个插件目录、跑 ESLint，忙机上单例超过 30 秒，钩子里给这条命令放宽到 120 秒。
const STATIC_TIMEOUT = '--testTimeout=120000';
const BOUNDARY =
  'tests/unit/plugin-server-import-boundary.test.ts tests/unit/o3-plugin-deps.test.ts tests/unit/plugin-boundaries.test.ts';
const SHELL = 'tests/unit/shell-allowed-ops.test.ts';

const STAGED_ENV = 'FENG_LINT_STAGED_SNAPSHOT';

afterEach(() => {
  delete process.env[STAGED_ENV];
});

describe('提交钩子按暂存的绝对路径挑静态单测', () => {
  it('插件 .mjs 出三份边界单测，文案检查只带上暂存的那一个文件', () => {
    expect(copyAndStaticTests([abs('plugins', 'task-board', 'center-service.mjs')])).toEqual([
      COPY + ' plugins/task-board/center-service.mjs',
      VITEST + ' ' + STATIC_TIMEOUT + ' ' + BOUNDARY,
    ]);
  });

  it('Windows 反斜杠绝对路径也按仓库根相对路径判断', () => {
    // 本机是 Windows：resolve 给的就是反斜杠写法；再显式拼一份，确保反斜杠也被归一化。
    const backslash = abs('plugins', 'render-run', 'server', 'index.mjs').split('/').join('\\');
    expect(copyAndStaticTests([backslash])).toEqual([
      COPY + ' plugins/render-run/server/index.mjs',
      VITEST + ' ' + STATIC_TIMEOUT + ' ' + BOUNDARY,
    ]);
  });

  it('插件 client 的 .tsx 出外壳放行单测：只跑外壳放行，不跟着放宽超时', () => {
    expect(
      copyAndStaticTests([abs('plugins', 'render-run', 'client', 'ui', 'ExecutionBar.tsx')]),
    ).toEqual([COPY + ' plugins/render-run/client/ui/ExecutionBar.tsx', VITEST + ' ' + SHELL]);
  });

  it('apps/shell/main.ts 出外壳放行单测', () => {
    expect(copyAndStaticTests([abs('apps', 'shell', 'main.ts')])).toEqual([
      COPY + ' apps/shell/main.ts',
      VITEST + ' ' + SHELL,
    ]);
  });

  it('外壳 src 下的文件加跑本体范围检查（新文件没登记当场拦下）', () => {
    expect(copyAndStaticTests([abs('apps', 'shell', 'src', 'shell-log.ts')])).toEqual([
      COPY + ' apps/shell/src/shell-log.ts',
      'node scripts/check-shell-scope.mjs',
    ]);
  });

  it('apps/ui 下的文件只做文案检查，不出 vitest', () => {
    expect(copyAndStaticTests([abs('apps', 'ui', 'src', 'some-panel.ts')])).toEqual([
      COPY + ' apps/ui/src/some-panel.ts',
    ]);
  });

  it('两类同时命中只出一条 vitest，收齐四份单测', () => {
    const commands = copyAndStaticTests([
      abs('plugins', 'task-board', 'center-service.mjs'),
      abs('plugins', 'render-run', 'client', 'ui', 'rerun-sender.ts'),
    ]);
    expect(commands).toHaveLength(2);
    expect(commands.filter((command: string) => command.startsWith(VITEST))).toEqual([
      VITEST + ' ' + STATIC_TIMEOUT + ' ' + BOUNDARY + ' ' + SHELL,
    ]);
  });

  it('命中静态单测时开暂存快照开关，只跑文案检查时不开', () => {
    delete process.env[STAGED_ENV];
    expect(copyAndStaticTests([abs('apps', 'ui', 'src', 'some-panel.ts')])).toEqual([
      COPY + ' apps/ui/src/some-panel.ts',
    ]);
    expect(process.env[STAGED_ENV]).toBeUndefined();

    copyAndStaticTests([abs('plugins', 'task-board', 'center-service.mjs')]);
    expect(process.env[STAGED_ENV]).toBe('1');
  });
});
