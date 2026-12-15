// 提交前只检查暂存的文件：格式、私人路径、密钥、文案，以及改到插件/外壳时跑对应的静态单测，
// 几秒到二十秒内结束。静态单测只跑固定的几份（导入边界、插件依赖、插件边界、外壳放行），两类
// 文件同时命中合成一条 vitest，不另起进程；全部单测仍由各张卡的验收命令在提交前跑（钩子跑全量
// 单测要占好几分钟、全程握着 .git/index.lock，别的成员等锁会超时）。
// 钩子只检查、不写回工作区（原因见 docs/诊断/按路径提交时钩子写回旧版.md）：带 --no-stash 和
// --no-hide-partially-staged，lint-staged 不备份、不还原、不 git add，工作区在提交开始后又变也不会
// 被写回旧版或留下冲突标记。格式不合规时钩子报错拦下，先跑 `npx pnpm format <文件>` 再交。
// 用仓库同一份 eslint / prettier 配置，参数和 `pnpm lint:eslint`、`pnpm format` 保持一致
// （prettier 的 --config / --ignore-path 与 format 脚本相同，只是只检查、不写盘）。
// 私人路径检查和密钥检查按同一批暂存文件跑：check-private-paths --files、
// scan-secrets --files 都只查传进来的文件，规则和全仓扫描一致，几秒内结束。
// 原 .githooks/pre-commit 从没生效（仓库没设 core.hooksPath，钩子是 simple-git-hooks 调的这份），
// 它查的几样挪到这里：暂存了 .ts/.tsx 跑增量类型检查（scripts/staged-typecheck.mjs），暂存了样式文件跑
// stylelint 和样式令牌检查（check-tokens --staged）。AGENTS.md 里靠记得的几条也在这里挡：改到代码结构
// 文档管着的文件查文档跟没跟上，改功能文件查单一出处，改端到端查覆盖登记。

import { dirname, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const VITEST = 'npx vitest run --config config/vitest.config.ts';
// 三份插件静态单测要扫整个插件目录，还要用 ESLint 的 lintText 加载整份 eslint 配置和类型解析器，
// 机器忙时（几个会话的单测、端到端一起跑）单例超过 config/vitest.config.ts 的 30 秒上限，做完的件
// 提交不进去（12-11 t2160 两次提交被挡在 o3-plugin-deps/plugin-boundaries/plugin-server-import-boundary
// 的 TestTimeoutError，t2158 也在 plugin-boundaries 超时）。钩子里只把跑这三份的那条命令放到 120 秒，
// 别的检查照旧。
const STATIC_TEST_TIMEOUT = '--testTimeout=120000';
const PLUGIN_BOUNDARY_TESTS = [
  'tests/unit/plugin-server-import-boundary.test.ts',
  'tests/unit/o3-plugin-deps.test.ts',
  'tests/unit/plugin-boundaries.test.ts',
];
const SHELL_ALLOWED_OPS = 'tests/unit/shell-allowed-ops.test.ts';

/**
 * 一批暂存的源码文件 → 只查这些文件的文案检查，加上按需的一条合并 vitest 命令。
 * 插件 .mjs 跑导入边界/插件依赖/插件边界三份；插件 client 的 .ts/.tsx 或外壳 main.ts 跑外壳
 * 放行；两类同时命中合成一条 vitest。lint-staged 每个 glob 各起一次任务，所以这三处命中共用
 * 一个 glob 和这个函数，保证只跑一次。
 * lint-staged 不带 --relative 时给函数任务的是绝对路径（Windows 上是反斜杠），先换成相对
 * 仓库根、正斜杠的写法再判断；传给文案检查的也是这份相对路径。
 */
const repoRoot = dirname(dirname(fileURLToPath(import.meta.url)));

/** 绝对路径（含 Windows 反斜杠）→ 相对仓库根、正斜杠。 */
function repoPath(file) {
  return relative(repoRoot, file).split(sep).join('/');
}

export function copyAndStaticTests(files) {
  const list = (Array.isArray(files) ? files : [files]).map(repoPath);
  const commands = [];
  // 文案检查和全仓扫描同一口径：跳过 .test./.spec. 文件，碰旧单测不用先改一堆无关测试数据（t1948）。
  const copyFiles = list.filter(
    (file) => /\.(mjs|ts|tsx)$/.test(file) && !/\.(test|spec)\.[^/]+$/.test(file),
  );
  if (copyFiles.length > 0) {
    commands.push(`node scripts/check-copy.mjs --files ${copyFiles.join(' ')}`);
  }
  const targets = [];
  if (list.some((file) => /^plugins\/.*\.mjs$/.test(file))) {
    targets.push(...PLUGIN_BOUNDARY_TESTS);
  }
  if (
    list.some(
      (file) =>
        /^plugins\/[^/]+\/client\/.*\.(ts|tsx)$/.test(file) || file === 'apps/shell/main.ts',
    )
  ) {
    targets.push(SHELL_ALLOWED_OPS);
  }
  if (targets.length > 0) {
    // 钩子里的四份静态单测只看这次要提交的快照：别的会话没暂存、没提交的越界文件不该挡下提交
    // （t1956）。函数任务在 lint-staged 主进程执行，这里设的环境变量被它 spawn 的 vitest 子进程
    // 继承；四份单测由 tests/unit/helpers/repo-files.ts 按这个变量切到 git ls-files + cat-file
    // 的暂存快照。手动跑 vitest 时没有这个变量，照旧扫工作区。命令字符串不能写 VAR=1 前缀：
    // lint-staged 用 parseArgsStringToArgv 解析命令，前缀会被当成程序名。
    globalThis.process.env['FENG_LINT_STAGED_SNAPSHOT'] = '1';
    // 只带三份插件边界单测时放宽超时；只跑外壳放行那条照旧用 config 里的 30 秒。
    const timeout = PLUGIN_BOUNDARY_TESTS.some((test) => targets.includes(test))
      ? ' ' + STATIC_TEST_TIMEOUT
      : '';
    commands.push(`${VITEST}${timeout} ${targets.join(' ')}`);
  }
  // 外壳 src 下加了新文件：本体范围检查（scripts/check-shell-scope.mjs）只在 lint 里跑，提交时漏过一次
  // （2026-12-09 t1794 新加 shell-log.ts 没登记就进了主线），改到外壳 src 的提交当场查，一秒内结束。
  // 界面 components 下新建目录也归它查：2026-12-10 plugin-center/ 没登记就进了主线，到下一次碰外壳的提交才拦下。
  if (
    list.some(
      (file) =>
        /^apps\/shell\/src\/[^/]+\.ts$/.test(file) || file.startsWith('apps/ui/src/components/'),
    )
  ) {
    commands.push('node scripts/check-shell-scope.mjs');
  }
  return commands;
}

// 文案检查按全仓扫描的源码范围取暂存文件：只查这些文件；顺带按文件类型跑静态单测。
const SOURCE_GLOB =
  '{apps/ui/src,apps/shell,apps/base/src,packages/contracts/src,plugins}/**/*.{mjs,ts,tsx}';

/** 代码结构文档管着的文件：四类单元下的源码、清单，功能文件，以及生成出来的文档本身。 */
const CODE_DOCS_GLOB = '{apps,packages,plugins,tools}/**/*.{ts,tsx,mts,mjs,js,cjs,json}';

export default {
  '*.{ts,tsx,mjs,cjs,js}': [
    // eslint 忽略掉的文件（config/eslint.config.js 的 ignores）不算错，不报警告
    'eslint -c config/eslint.config.js --no-warn-ignored',
    'prettier --config config/.prettierrc --ignore-path config/.prettierignore --check',
  ],
  '*.{ts,tsx,mjs,js,md,json,css,html,yml,yaml}': [
    'node scripts/check-private-paths.mjs --files',
    'node scripts/scan-secrets.mjs --files',
  ],
  '*.{png,jpg,jpeg,webp,gif,bmp,avif,ico}': ['node scripts/check-private-paths.mjs --files'],
  [SOURCE_GLOB]: copyAndStaticTests,
  // 不带文件参数：tsc 按工程跑，文件多时 lint-staged 拆批会让它跑几遍；暂存清单脚本自己从 git 取。
  '*.{ts,tsx}': () => 'node scripts/staged-typecheck.mjs',
  // stylelint 的范围和 npx pnpm lint:tokens 一致；格式所有样式文件都查。
  '{apps/ui/src,plugins}/**/*.css':
    'stylelint --config config/.stylelintrc.json --allow-empty-input',
  '*.css': 'prettier --config config/.prettierrc --ignore-path config/.prettierignore --check',
  // 样式令牌：引用没定义的令牌、写裸色值。和 npx pnpm lint:tokens 同一套规则，只查暂存的 css/ts/tsx。
  '*.{css,ts,tsx}': 'node scripts/check-tokens.mjs --staged',
  // 和这次改动有关的代码结构页拿暂存区里的版本比；只是别人没生成的页只提醒、不挡。
  [`{${CODE_DOCS_GLOB},docs/功能/*.json,docs/代码结构/**/*.md}`]:
    'node scripts/gen-code-docs.mjs --staged',
  'docs/功能/**': () => 'node scripts/check-feature-docs.mjs',
  'tests/e2e/**/*.{ts,mjs}': () => 'node scripts/affected-checks.mjs --只查登记',
};
