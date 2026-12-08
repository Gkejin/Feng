#!/usr/bin/env node
/**
 * 出包检查：区分「正式对外发布」与「本机功能测试更新（--测试版）」。
 * - 正式发布（默认）：类型、规范、令牌、编译全跑；单测按改动决定全跑或 vitest --changed（锁文件变动不拉回全量）；
 *   端到端按每份测试文件第一行「// 覆盖：」选（本机从不全跑端到端，只加跑冒烟组 SMOKE_E2E，全量交 GitHub 自动检查）。
 * - 测试版（--测试版）：纯轻量增量，绝不跑全仓 lint / typecheck / 全量单测 / 全量端到端：
 *   只对相对上次出包有变动的现存文件跑精准 eslint 与 prettier、只跑受影响包/应用的 tsconfig 类型检查、
 *   单测有基线提交时单次跑 vitest --changed <base>（无基线时才回退 vitest related，纯文档改动直接跳过）、
 *   端到端只在有界面/外壳/核心插件改动时跑最小冒烟子集。
 * 用法：
 *   node scripts/affected-checks.mjs [--全部 | --测试版]
 *   node scripts/affected-checks.mjs --只查登记（lint 用：每份端到端都登记了覆盖）
 */
import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { delimiter, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const E2E_DIR = 'tests/e2e';
const DECLARATION = /^\/\/ 覆盖：(.+)$/u;
const ALL = '全部';
const BATCH_SIZE = 40;

/** 有改动就跑的冒烟组：插件都起得来、主界面布局、对话、执行条、设置页。全量只在 GitHub 上跑。 */
export const SMOKE_E2E = [
  'tests/e2e/all-plugins-start.spec.ts',
  'tests/e2e/layout.spec.ts',
  'tests/e2e/m8-s24.spec.ts',
  'tests/e2e/m6-s19-execution.spec.ts',
  'tests/e2e/settings-skeleton.spec.ts',
];

/** 人人都用的插件：改了它们，哪条端到端都可能受影响。 */
const CORE_PLUGINS = new Set([
  'plugin-host',
  'ui-frame',
  'chat',
  'groups',
  'settings',
  'guard',
  'member-registry',
  'acp-driver',
]);
/** 界面里按功能分开的几块；components 下别的文件夹和直接放的文件都算人人都用。 */
const UI_AREAS = new Set([
  'health',
  'inbox',
  'memory',
  'preview',
  'reading',
  'recovery',
  'schedule',
  'settings',
  'status',
  'update',
]);
/** 只影响文档、单测或检查脚本，不用跑端到端。 */
const NO_E2E = [
  /^docs\//u,
  /\.md$/u,
  /^tests\/unit\//u,
  /\.test\.(?:ts|tsx|mjs|cjs)$/u,
  /^\.githooks\//u,
  /^scripts\/(?:check-|scan-secrets|gen-code-docs|public-gate|third-party-licenses|affected-checks)/u,
  /^config\/(?:\.secrets-allow|\.stylelintrc\.json|eslint\.config\.js|\.prettierrc|\.prettierignore)$/u,
  /^(?:LICENSE|THIRD_PARTY_[A-Z_]+\.md|\.gitignore|\.nvmrc)$/u,
];
/** 单测不靠 import 读到的东西（配置、脚本、清单）：改了就全跑单测；锁文件变化不拉回全量。 */
const UNIT_FULL = [/^config\//u, /^package\.json$/u, /^scripts\//u, /^tests\/unit\/helpers\//u];

/** 产物、依赖与第三方目录：不纳入增量检查。 */
const GENERATED_OR_VENDOR = [
  /^vendor\//u,
  /(?:^|\/)node_modules\//u,
  /(?:^|\/)dist\//u,
  /^build\//u,
  /^\.cache\//u,
  /^\.vitest\//u,
  /^coverage\//u,
  /^test-results\//u,
  /^发布\//u,
  /^运行数据\//u,
  /(?:^|\/)Magpie插件\//u,
];

/** 对齐 config/eslint.config.js 的 ignores。 */
const ESLINT_IGNORES = [
  ...GENERATED_OR_VENDOR,
  /^plugins\/gemini-bridge\/extension\//u,
  /^apps\/ui\/src\/lib\/utils\.ts$/u,
];

/** 对齐 config/.prettierignore 的忽略项。 */
const PRETTIER_IGNORES = [
  ...GENERATED_OR_VENDOR,
  /^pnpm-lock\.yaml$/u,
  /^plugins\/gemini-bridge\/extension\//u,
  /(?:^|\/)extension\/src\/bootstrap\.js$/u,
  /\.md$/u,
];

/** 测试版增量单测跳过的路径（文档、锁文件、端到端与忽略目录）。 */
const UNIT_TARGET_IGNORES = [
  ...GENERATED_OR_VENDOR,
  /^docs\//u,
  /\.md$/u,
  /^pnpm-lock\.yaml$/u,
  /^\.githooks\//u,
  /^tests\/e2e\//u,
  /^(?:LICENSE|THIRD_PARTY_[A-Z_]+\.md|\.gitignore|\.nvmrc)$/u,
];

/** 测试版下绝不触发端到端的改动（纯文档、单测、脚本、配置、锁文件、工具等）。 */
const TEST_BUILD_NO_E2E = [
  ...GENERATED_OR_VENDOR,
  /^docs\//u,
  /\.md$/u,
  /^tests\/unit\//u,
  /\.test\.(?:[cm]?[jt]sx?)$/u,
  /^scripts\//u,
  /^config\//u,
  /^tools\//u,
  /^\.githooks\//u,
  /^pnpm-lock\.yaml$/u,
  /^package\.json$/u,
  /^(?:.+\/)?tsconfig(?:\.[^/]+)?\.json$/u,
  /^(?:LICENSE|THIRD_PARTY_[A-Z_]+\.md|\.gitignore|\.nvmrc)$/u,
];

const ESLINT_EXT = /\.(?:ts|tsx|mjs|cjs|js)$/u;
const PRETTIER_EXT = /\.(?:ts|tsx|mjs|cjs|js|json|css|html|yml|yaml)$/u;
const TS_OR_JS_EXT = /\.(?:[cm]?[jt]sx?|d\.[cm]?ts)$/u;
const UNIT_SOURCE_EXT = /\.(?:[cm]?[jt]sx?)$/u;
const TSCONFIG_FILE = /^(?:.+\/)?tsconfig(?:\.[^/]+)?\.json$/u;

/** @typedef {{ root?: string; exists?: (file: string) => boolean }} SelectOptions */

/**
 * 归一化路径为相对仓库根、正斜杠写法。
 * @param {string} file
 * @returns {string}
 */
function normalizePath(file) {
  return file.replaceAll('\\', '/').replace(/^\.\//u, '');
}

/**
 * 构造文件存在性判断函数；单测可注入自定义 exists 免依赖磁盘。
 * @param {SelectOptions} [options]
 * @returns {(file: string) => boolean}
 */
function resolveExists(options) {
  if (options?.exists !== undefined) return options.exists;
  const root = options?.root ?? ROOT;
  return (file) => existsSync(join(root, file));
}

/**
 * 改动落在哪一块：none 不影响端到端；all 全跑；否则是一个路径前缀，登记了它的端到端才跑。
 * @param {string} file 相对仓库根、用 / 分隔
 */
export function e2eUnitOf(file) {
  const normalized = normalizePath(file);
  if (NO_E2E.some((pattern) => pattern.test(normalized))) return 'none';
  if (normalized.startsWith(`${E2E_DIR}/`) && normalized.endsWith('.spec.ts')) return normalized;
  const parts = normalized.split('/');
  if (parts[0] === 'plugins' && parts.length > 2 && !CORE_PLUGINS.has(parts[1] ?? ''))
    return `plugins/${parts[1]}`;
  if (
    normalized.startsWith('apps/ui/src/components/') &&
    parts.length > 5 &&
    UI_AREAS.has(parts[4] ?? '')
  ) {
    return `apps/ui/src/components/${parts[4]}`;
  }
  if (['风', '知识库', '启动器'].includes(parts[1] ?? '') && parts[0] === 'apps')
    return `apps/${parts[1]}`;
  return 'all';
}

/**
 * 选哪些端到端：all 全跑，否则是测试文件列表（可能为空）。
 * @param {readonly string[]} changed
 * @param {ReadonlyMap<string, readonly string[] | '全部'>} declarations 测试文件 → 登记的路径前缀
 */
export function selectE2e(changed, declarations) {
  const units = new Set(changed.map(e2eUnitOf).filter((unit) => unit !== 'none'));
  if (units.size === 0) return { all: false, specs: [] };
  const specs = [...declarations]
    .filter(
      ([spec, covers]) =>
        units.has(spec) ||
        SMOKE_E2E.includes(spec) ||
        (covers !== ALL && covers.some((prefix) => units.has(prefix))),
    )
    .map(([spec]) => spec)
    .sort();
  return { all: false, specs };
}

/** @param {readonly string[]} changed */
export function needsFullUnit(changed) {
  return changed.some((file) => {
    const normalized = normalizePath(file);
    return UNIT_FULL.some((pattern) => pattern.test(normalized));
  });
}

/**
 * 测试版增量 eslint：只选相对基线有变动的现存 .ts/.tsx/.mjs/.cjs/.js 文件（排除 eslint 忽略项）。
 * @param {readonly string[]} changed
 * @param {SelectOptions} [options]
 * @returns {string[]}
 */
export function selectEslintFiles(changed, options) {
  const exists = resolveExists(options);
  const picked = new Set();
  for (const raw of changed) {
    const file = normalizePath(raw);
    if (!ESLINT_EXT.test(file)) continue;
    if (ESLINT_IGNORES.some((pattern) => pattern.test(file))) continue;
    if (!exists(file)) continue;
    picked.add(file);
  }
  return [...picked].sort();
}

/**
 * 测试版增量 prettier：只选相对基线有变动的现存受管文件（排除 .prettierignore 忽略项）。
 * @param {readonly string[]} changed
 * @param {SelectOptions} [options]
 * @returns {string[]}
 */
export function selectPrettierFiles(changed, options) {
  const exists = resolveExists(options);
  const picked = new Set();
  for (const raw of changed) {
    const file = normalizePath(raw);
    if (!PRETTIER_EXT.test(file)) continue;
    if (PRETTIER_IGNORES.some((pattern) => pattern.test(file))) continue;
    if (!exists(file)) continue;
    picked.add(file);
  }
  return [...picked].sort();
}

/**
 * 测试版增量类型检查：只选变动涉及到的包/应用 tsconfig（改了 tests/ 或 *.test.ts 加跑根 tsconfig.json；无 TS/JS 改动返回空）。
 * @param {readonly string[]} changed
 * @param {SelectOptions} [options]
 * @returns {string[]}
 */
export function selectTsconfigs(changed, options) {
  const exists = resolveExists(options);
  const configs = new Set();
  const addIfExists = (tsconfig) => {
    if (exists(tsconfig)) configs.add(tsconfig);
  };

  for (const raw of changed) {
    const file = normalizePath(raw);
    if (GENERATED_OR_VENDOR.some((pattern) => pattern.test(file))) continue;
    if (/^plugins\/gemini-bridge\/extension\//u.test(file)) continue;

    if (TSCONFIG_FILE.test(file)) {
      if (file !== 'config/tsconfig.base.json') addIfExists(file);
      continue;
    }
    if (!TS_OR_JS_EXT.test(file)) continue;

    const isTest = /\.(?:test|spec)\.(?:ts|tsx)$/u.test(file);
    const parts = file.split('/');

    if (file === 'apps/shell/preload.ts') {
      addIfExists('apps/shell/tsconfig.preload.json');
      continue;
    }

    if (parts[0] === 'apps' && parts.length >= 2) {
      const app = parts[1] ?? '';
      if (app === 'shell' || app === 'base') {
        if (isTest) addIfExists('tsconfig.json');
        else addIfExists(`apps/${app}/tsconfig.json`);
      } else {
        addIfExists(`apps/${app}/tsconfig.json`);
        if (isTest || (app === 'ui' && /\.d\.ts$/u.test(file))) addIfExists('tsconfig.json');
      }
      continue;
    }

    if (parts[0] === 'packages' && parts.length >= 2) {
      const pkg = parts[1] ?? '';
      if (pkg === 'contracts' || pkg === 'store') {
        if (isTest) addIfExists('tsconfig.json');
        else addIfExists(`packages/${pkg}/tsconfig.json`);
      } else {
        addIfExists(`packages/${pkg}/tsconfig.json`);
        if (isTest) addIfExists('tsconfig.json');
      }
      continue;
    }

    if (parts[0] === 'plugins' && parts.length >= 2) {
      const plugin = parts[1] ?? '';
      addIfExists(`plugins/${plugin}/tsconfig.json`);
      if (parts[2] === 'client' && /\.tsx?$/u.test(file)) addIfExists('plugins/tsconfig.json');
      if (isTest) addIfExists('tsconfig.json');
      continue;
    }

    if (parts[0] === 'tools' && parts.length >= 2) {
      addIfExists(`tools/${parts[1]}/tsconfig.json`);
      if (isTest) addIfExists('tsconfig.json');
      continue;
    }

    if (parts[0] === 'tests' || /^config\/[^/]+\.config\.ts$/u.test(file) || isTest) {
      addIfExists('tsconfig.json');
    }
  }
  return [...configs].sort();
}

/**
 * 测试版增量单测目标：只选相对基线有变动的现存 JS/TS 源码与单测文件，交由 vitest related 跑受影响单测；纯文档改动返回空。
 * @param {readonly string[]} changed
 * @param {SelectOptions} [options]
 * @returns {string[]}
 */
export function selectUnitTargets(changed, options) {
  const exists = resolveExists(options);
  const picked = new Set();
  for (const raw of changed) {
    const file = normalizePath(raw);
    if (UNIT_TARGET_IGNORES.some((pattern) => pattern.test(file))) continue;
    if (!UNIT_SOURCE_EXT.test(file)) continue;
    if (!exists(file)) continue;
    picked.add(file);
  }
  return [...picked].sort();
}

/**
 * 测试版端到端选择：只在有界面、外壳或核心插件改动时跑最小冒烟组 SMOKE_E2E；
 * 直接改了具体端到端用例文件时一并带上；纯文档、单测、脚本、锁文件及非核心纯后端改动不跑端到端。
 * @param {readonly string[]} changed
 * @returns {string[]}
 */
export function selectTestBuildE2e(changed) {
  const specs = new Set();
  let needsSmoke = false;

  for (const raw of changed) {
    const file = normalizePath(raw);
    if (TEST_BUILD_NO_E2E.some((pattern) => pattern.test(file))) continue;
    if (file.startsWith(`${E2E_DIR}/`) && file.endsWith('.spec.ts')) {
      specs.add(file);
      continue;
    }
    const parts = file.split('/');
    const isUi = file.startsWith('apps/ui/') || /^plugins\/[^/]+\/client\//u.test(file);
    const isShell = file.startsWith('apps/shell/');
    const isCorePlugin =
      parts[0] === 'plugins' && parts.length > 2 && CORE_PLUGINS.has(parts[1] ?? '');
    if (isUi || isShell || isCorePlugin) needsSmoke = true;
  }

  if (needsSmoke) {
    for (const spec of SMOKE_E2E) specs.add(spec);
  }
  return [...specs].sort();
}

/**
 * 汇总测试版一次增量检查的全部清单（纯函数，便于单测验证）。
 * @param {readonly string[]} changed
 * @param {SelectOptions} [options]
 * @returns {{
 *   eslintFiles: string[];
 *   prettierFiles: string[];
 *   tsconfigs: string[];
 *   unitTargets: string[];
 *   e2eSpecs: string[];
 * }}
 */
export function planTestBuildChecks(changed, options) {
  return {
    eslintFiles: selectEslintFiles(changed, options),
    prettierFiles: selectPrettierFiles(changed, options),
    tsconfigs: selectTsconfigs(changed, options),
    unitTargets: selectUnitTargets(changed, options),
    e2eSpecs: selectTestBuildE2e(changed),
  };
}

/**
 * 规划测试版单测执行方式：
 * - unitTargets 为空（纯文档/锁文件改动）：跳过单测；
 * - 有上次出包基线提交 base：单次调用 vitest run --changed <base>，只建一次依赖图、零重复执行；
 * - 无基线提交（base 为 null）：回退按少量现存变动文件跑 vitest related。
 * @param {string | null} base
 * @param {readonly string[]} unitTargets
 * @returns {{ mode: 'skip' } | { mode: 'changed'; command: 'vitest'; args: string[] } | { mode: 'related'; command: 'vitest'; files: string[] }}
 */
export function planTestBuildUnitCommand(base, unitTargets) {
  if (unitTargets.length === 0) return { mode: 'skip' };
  const normalizedBase = base === null ? '' : base.trim();
  if (normalizedBase !== '') {
    return {
      mode: 'changed',
      command: 'vitest',
      args: [
        'run',
        '--config',
        'config/vitest.config.ts',
        '--changed',
        normalizedBase,
        '--coverage=false',
        '--passWithNoTests',
      ],
    };
  }
  return { mode: 'related', command: 'vitest', files: [...unitTargets] };
}

/**
 * 读每份端到端第一行的「// 覆盖：」。
 * @param {string} root
 * @returns {{ declarations: Map<string, string[] | '全部'>, problems: string[] }}
 */
export function readDeclarations(root) {
  const declarations = new Map();
  const problems = [];
  for (const name of readdirSync(join(root, E2E_DIR))
    .filter((file) => file.endsWith('.spec.ts'))
    .sort()) {
    const spec = `${E2E_DIR}/${name}`;
    const first = readFileSync(join(root, spec), 'utf8').split(/\r?\n/u)[0] ?? '';
    const match = DECLARATION.exec(first);
    if (match === null) {
      problems.push(
        `${spec} 第一行没写「// 覆盖：」（写它测的插件或界面路径，人人都用的写「全部」）`,
      );
      continue;
    }
    const value = (match[1] ?? '').trim();
    if (value === ALL) {
      declarations.set(spec, ALL);
      continue;
    }
    const prefixes = value.split(/\s+/u);
    for (const prefix of prefixes) {
      if (!existsSync(join(root, prefix))) problems.push(`${spec} 登记的 ${prefix} 不存在`);
    }
    declarations.set(spec, prefixes);
  }
  return { declarations, problems };
}

function git(args) {
  return spawnSync('git', ['-c', 'core.quotepath=false', ...args], { cwd: ROOT, encoding: 'utf8' });
}

/** 上一次出发布的提交；没有或仓库里找不到给 null。 */
function lastReleaseCommit() {
  try {
    const manifest = JSON.parse(readFileSync(join(ROOT, '发布', 'feng-update.json'), 'utf8'));
    const commit = manifest?.commit;
    if (typeof commit !== 'string' || commit === '') return null;
    return git(['cat-file', '-e', `${commit}^{commit}`]).status === 0 ? commit : null;
  } catch {
    return null;
  }
}

function changedSince(base) {
  const lines = (args) =>
    git(args)
      .stdout.split('\n')
      .map((line) => line.trim())
      .filter(Boolean);
  return [
    ...new Set([
      ...lines(['diff', '--name-only', base, '--']),
      ...lines(['ls-files', '--others', '--exclude-standard']),
    ]),
  ].sort();
}

/** 测试版找不到上次出包记录时，取当前未提交改动或最近一次提交改动，绝不退回全量检查。 */
function changedForTestBuild(base) {
  if (base !== null) {
    return { source: `上一次出发布 ${base.slice(0, 7)}`, files: changedSince(base) };
  }
  const working = changedSince('HEAD');
  if (working.length > 0) {
    return { source: '找不到上一次出发布，改为检查相对 HEAD 的未提交改动', files: working };
  }
  const latest = git(['diff', '--name-only', 'HEAD~1', 'HEAD'])
    .stdout.split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
    .sort();
  return { source: '找不到上一次出发布且工作区干净，改为检查最近一次提交', files: latest };
}

function envWithLocalBin() {
  const binDir = join(ROOT, 'node_modules', '.bin');
  const env = { ...process.env };
  const pathKey = Object.keys(env).find((key) => key.toLowerCase() === 'path') ?? 'PATH';
  const current = env[pathKey] ?? '';
  if (!current.split(delimiter).includes(binDir)) {
    env[pathKey] = current === '' ? binDir : `${binDir}${delimiter}${current}`;
  }
  return env;
}

function run(command, args) {
  console.log(`$ ${[command, ...args].join(' ')}`);
  const result = spawnSync(command, args, {
    cwd: ROOT,
    stdio: 'inherit',
    shell: process.platform === 'win32',
    env: envWithLocalBin(),
  });
  if (result.status !== 0) process.exit(result.status ?? 1);
}

/** 分批执行带文件路径参数的命令，避免 Windows 命令行超长。 */
function runInBatches(command, beforeArgs, files, afterArgs = []) {
  for (let index = 0; index < files.length; index += BATCH_SIZE) {
    const batch = files.slice(index, index + BATCH_SIZE);
    run(command, [...beforeArgs, ...batch, ...afterArgs]);
  }
}

function runTestBuildChecks(base) {
  const { source, files: changed } = changedForTestBuild(base);
  const plan = planTestBuildChecks(changed);
  const unitPlan = planTestBuildUnitCommand(base, plan.unitTargets);
  console.log(`起点（测试版增量）：${source}，共 ${changed.length} 个变动文件`);
  console.log(
    `类型检查：${plan.tsconfigs.length === 0 ? '跳过（无 TS/JS 改动）' : `跑 ${plan.tsconfigs.length} 份：${plan.tsconfigs.join('、')}`}`,
  );
  console.log(
    `ESLint：${plan.eslintFiles.length === 0 ? '跳过' : `检查 ${plan.eslintFiles.length} 个变动文件`}`,
  );
  console.log(
    `Prettier：${plan.prettierFiles.length === 0 ? '跳过' : `检查 ${plan.prettierFiles.length} 个变动文件`}`,
  );
  console.log(
    unitPlan.mode === 'skip'
      ? '单测：跳过（无代码改动）'
      : unitPlan.mode === 'changed'
        ? `单测：vitest --changed ${(base ?? '').slice(0, 7)}（单次运行，${plan.unitTargets.length} 个变动文件）`
        : `单测：vitest related（无基线回退，${unitPlan.files.length} 个变动文件）`,
  );
  console.log(
    `端到端：${plan.e2eSpecs.length === 0 ? '不用跑' : `跑 ${plan.e2eSpecs.length} 份：${plan.e2eSpecs.join('、')}`}`,
  );

  for (const tsconfig of plan.tsconfigs) {
    run('tsc', ['-p', tsconfig, '--noEmit']);
  }
  runInBatches('eslint', ['-c', 'config/eslint.config.js', '--no-warn-ignored'], plan.eslintFiles);
  runInBatches(
    'prettier',
    ['--config', 'config/.prettierrc', '--ignore-path', 'config/.prettierignore', '--check'],
    plan.prettierFiles,
  );
  if (unitPlan.mode === 'changed') {
    run(unitPlan.command, unitPlan.args);
  } else if (unitPlan.mode === 'related') {
    runInBatches(unitPlan.command, ['related'], unitPlan.files, [
      '--run',
      '--config',
      'config/vitest.config.ts',
      '--coverage=false',
      '--passWithNoTests',
    ]);
  }
  if (plan.e2eSpecs.length > 0) {
    run('playwright', ['test', '--config', 'config/playwright.config.ts', ...plan.e2eSpecs]);
  }
}

function main() {
  const { declarations, problems } = readDeclarations(ROOT);
  if (process.argv.includes('--只查登记')) {
    for (const problem of problems) console.error(problem);
    if (problems.length > 0) process.exit(1);
    console.log(`端到端覆盖登记检查通过：${declarations.size} 份`);
    return;
  }
  if (problems.length > 0) {
    for (const problem of problems) console.error(problem);
    process.exit(1);
  }

  const testBuild = process.argv.includes('--测试版');
  const base = process.argv.includes('--全部') ? null : lastReleaseCommit();

  if (testBuild) {
    runTestBuildChecks(base);
    return;
  }

  const changed = base === null ? null : changedSince(base);
  const fullUnit = changed === null || needsFullUnit(changed);
  const e2e =
    changed === null ? { all: false, specs: [...SMOKE_E2E] } : selectE2e(changed, declarations);
  console.log(
    base === null
      ? '起点：找不到上一次出发布的提交，单测全跑、端到端只跑冒烟组'
      : `起点：上一次出发布 ${base.slice(0, 7)}，之后改了 ${changed?.length ?? 0} 个文件`,
  );
  console.log(`单测：${fullUnit ? '全跑（带覆盖率门槛）' : '只跑受影响的'}`);
  console.log(
    `端到端：${e2e.specs.length === 0 ? '不用跑' : `跑 ${e2e.specs.length} 份：${e2e.specs.join('、')}`}`,
  );

  run('pnpm', ['run', 'typecheck']);
  run('pnpm', ['run', 'lint']);
  run('pnpm', ['run', 'lint:tokens']);
  if (fullUnit)
    run('vitest', [
      'run',
      '--config',
      'config/vitest.config.ts',
      '--coverage',
      // 覆盖率模式显式带上全部单测根目录，保证发现和不带 --coverage 的全跑一致。
      'apps',
      'packages',
      'plugins',
      'tests/unit',
    ]);
  else
    run('vitest', [
      'run',
      '--config',
      'config/vitest.config.ts',
      '--changed',
      base ?? '',
      '--passWithNoTests',
    ]);
  run('pnpm', ['run', 'build']);
  if (e2e.specs.length > 0)
    run('playwright', ['test', '--config', 'config/playwright.config.ts', ...e2e.specs]);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) main();
