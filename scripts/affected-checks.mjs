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
 *   node scripts/affected-checks.mjs --测试版 --清单位置 <主仓发布目录> [--只列]
 *   node scripts/affected-checks.mjs --测试版 --只列（只打印起点与改动文件，不真跑检查）
 *   node scripts/affected-checks.mjs --只查登记（lint 用：每份端到端都登记了覆盖）
 * 上一次出发布的清单默认从脚本所在仓库根的「发布/feng-update.json」读；在出包目录（Feng-build）里跑时，
 * 用 --清单位置 <主仓发布目录> 指主仓的「发布」目录，脚本从那里读清单并按其中提交算改动范围。
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { assertNotMarvisNode } from './node-guard.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const E2E_DIR = 'tests/e2e';
const DECLARATION = /^\/\/ 覆盖：(.+)$/u;
const ALL = '全部';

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
  /^scripts\/(?:check-|scan-secrets|gen-code-docs|public-gate|third-party-licenses|affected-checks|e2e-ledger)/u,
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

/** 泄漏检查（scripts/verify-leak.mjs）装卸的三个插件后端、它用的插件宿主进程代码和它自己。 */
const LEAK_CHECK_PATHS = [
  /^plugins\/(?:leak-check|acp-driver|render-run)\/server\//u,
  /^apps\/base\/src\/kernel\/host\//u,
  /^scripts\/verify-leak\.mjs$/u,
];

/**
 * 测试版要不要跑泄漏检查：改到它装卸的插件后端、插件宿主进程或检查脚本本身才跑。
 * 为什么由程序选：dd1416d 给 render-run 加了一条订阅，提交时没人跑 verify:leak，
 * 期望的订阅数过期到下一次手动跑才发现。
 * @param {readonly string[]} changed
 * @returns {boolean}
 */
export function needsLeakCheck(changed) {
  return changed
    .map(normalizePath)
    .some((file) => LEAK_CHECK_PATHS.some((pattern) => pattern.test(file)));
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
 *   leakCheck: boolean;
 * }}
 */
export function planTestBuildChecks(changed, options) {
  return {
    eslintFiles: selectEslintFiles(changed, options),
    prettierFiles: selectPrettierFiles(changed, options),
    tsconfigs: selectTsconfigs(changed, options),
    unitTargets: selectUnitTargets(changed, options),
    e2eSpecs: selectTestBuildE2e(changed),
    leakCheck: needsLeakCheck(changed),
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

function git(args, opts = {}) {
  return spawnSync('git', ['-c', 'core.quotepath=false', ...args], {
    cwd: ROOT,
    encoding: 'utf8',
    ...(opts.cwd === undefined ? {} : { cwd: opts.cwd }),
  });
}

/** 清单位置：出包目录里跑时用 --清单位置 指主仓「发布」，没给照旧读脚本所在仓库根下的「发布」。 */
export function releaseDirOf(argv = process.argv) {
  const at = argv.indexOf('--清单位置');
  const value = at >= 0 ? argv[at + 1] : undefined;
  return value !== undefined && value.trim() !== '' ? value.trim() : join(ROOT, '发布');
}

/** 基线的提交从哪个仓库查：给了清单位置就查它的上一级（主仓），没给查脚本所在仓库根。 */
export function releaseRepoDir(argv = process.argv) {
  return argv.includes('--清单位置') ? join(releaseDirOf(argv), '..') : ROOT;
}

/** 从更新清单文本里取 commit；没有或不是非空字符串给 null。 */
export function commitFromManifest(text) {
  try {
    const commit = JSON.parse(text)?.commit;
    return typeof commit === 'string' && commit !== '' ? commit : null;
  } catch {
    return null;
  }
}

/**
 * 上一次出发布的提交；没有或仓库里找不到给 null。
 * @param {{
 *   releaseDir?: string;
 *   readFile?: (path: string) => string;
 *   existsCommit?: (commit: string) => boolean;
 *   repoDir?: string;
 * }} [deps]
 */
export function lastReleaseCommit(deps = {}) {
  const releaseDir = deps.releaseDir ?? releaseDirOf();
  const readFile = deps.readFile ?? ((path) => readFileSync(path, 'utf8'));
  const existsCommit =
    deps.existsCommit ??
    ((commit) => git(['cat-file', '-e', `${commit}^{commit}`], { cwd: deps.repoDir }).status === 0);
  try {
    const commit = commitFromManifest(readFile(join(releaseDir, 'feng-update.json')));
    if (commit === null) return null;
    return existsCommit(commit) ? commit : null;
  } catch {
    return null;
  }
}

const gitLines = (args) =>
  git(args)
    .stdout.split('\n')
    .map((line) => line.trim())
    .filter(Boolean);

/** @param {string} base @param {(args: string[]) => string[]} [lines] */
function changedSince(base, lines = gitLines) {
  return [
    ...new Set([
      ...lines(['diff', '--name-only', base, '--']),
      ...lines(['ls-files', '--others', '--exclude-standard']),
    ]),
  ].sort();
}

/**
 * 测试版找不到上次出包记录时，取当前未提交改动或最近一次提交改动，绝不退回全量检查。
 * @param {string | null} base
 * @param {{ lines?: (args: string[]) => string[] }} [deps]
 */
export function changedForTestBuild(base, deps = {}) {
  const lines = deps.lines ?? gitLines;
  if (base !== null) {
    return { source: `上一次出发布 ${base.slice(0, 7)}`, files: changedSince(base, lines) };
  }
  const working = changedSince('HEAD', lines);
  if (working.length > 0) {
    return { source: '找不到上一次出发布，改为检查相对 HEAD 的未提交改动', files: working };
  }
  const latest = lines(['diff', '--name-only', 'HEAD~1', 'HEAD']).sort();
  return { source: '找不到上一次出发布且工作区干净，改为检查最近一次提交', files: latest };
}

/** 提交钩子跑静态单测时设的快照标记：四份边界单测据此读暂存索引，索引坏掉时自己回退读工作区。
 *  放在这里让钩子的验收和脚本共用同一份开关定义，避免两边写歪标记名。
 */
export function lintStagedSnapshotEnv(base = process.env) {
  return { ...base, FENG_LINT_STAGED_SNAPSHOT: '1' };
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

/**
 * 跑一条命令并把退出码交回（失败不退出），供要看结果再决定下一步的检查用。
 * @param {string} command
 * @param {readonly string[]} args
 * @param {Record<string, string | undefined>} [env]
 * @returns {number}
 */
function runStatus(command, args, env) {
  console.log(`$ ${[command, ...args].join(' ')}`);
  const result = spawnSync(command, args, {
    cwd: ROOT,
    stdio: 'inherit',
    shell: process.platform === 'win32',
    env: env ?? envWithLocalBin(),
  });
  return result.status ?? 1;
}

function run(command, args) {
  const status = runStatus(command, args);
  if (status !== 0) process.exit(status);
}

/**
 * 冒烟端到端的运行环境：没显式设 FENG_E2E_WORKERS 时设成 1 串着跑。
 * 为什么串行：两个并行进程争一个端到端名额（tests/e2e/helpers/appWindow.ts 里 e2e 名额那一段）时，
 * 排在后面的那条常跑满超时——2026-12-10 04:46 出测试版 all-plugins-start 跑满 114 秒、04:53 layout
 * 跑满 100 秒，同一份产物单跑都只要 19 秒。
 * @param {Record<string, string | undefined>} [base]
 * @returns {Record<string, string | undefined>}
 */
export function smokeRunEnv(base = process.env) {
  const env = { ...base };
  if (env['FENG_E2E_WORKERS'] === undefined) env['FENG_E2E_WORKERS'] = '1';
  return env;
}

/**
 * 从 Playwright JSON 报告里取没过的端到端文件（去重、排序）：specs 挂在 suites 树上逐层看 ok。
 * @param {unknown} report
 * @returns {string[]}
 */
export function failedSpecsFromReport(report) {
  const failed = new Set();
  /** @param {any} suite */
  const walk = (suite) => {
    if (suite === null || typeof suite !== 'object') return;
    for (const spec of suite.specs ?? []) {
      if (spec?.ok === false && typeof spec.file === 'string' && spec.file !== '')
        failed.add(normalizePath(spec.file));
    }
    for (const child of suite.suites ?? []) walk(child);
  };
  const suites = /** @type {any} */ (report)?.suites ?? [];
  for (const suite of suites) walk(suite);
  return [...failed].sort();
}

/**
 * 冒烟组没过时，把没过的文件按文件单独重跑（--workers=1）：重跑过了算过，还不过才判不过。
 * @param {readonly string[]} failed 第一次跑没过的端到端文件
 * @param {(spec: string) => number} runOne 注入执行器：单独跑一个文件，交回退出码
 * @returns {{ passed: boolean; recovered: string[]; stillFailing: string[]; lines: string[] }}
 */
export function retryFailedSmoke(failed, runOne) {
  const recovered = [];
  const stillFailing = [];
  const lines = [];
  for (const spec of failed) {
    const reason = `${spec} 第一次跑没过（多为并行争名额跑满超时）`;
    if (runOne(spec) === 0) {
      recovered.push(spec);
      lines.push(`${reason}，单独 --workers=1 重跑过了，算过`);
    } else {
      stillFailing.push(spec);
      lines.push(`${reason}，单独 --workers=1 重跑还是没过，判不过`);
    }
  }
  return { passed: stillFailing.length === 0, recovered, stillFailing, lines };
}

/**
 * 跑一批端到端文件。正式发布（retryFailed 为假）一次跑完，失败直接判不过；
 * 测试版（retryFailed 为真）由调用方串行跑，没过的文件按文件单独 --workers=1 重跑一次，重跑过算过。
 * @param {readonly string[]} specs
 * @param {{
 *   retryFailed: boolean;
 *   run: (args: readonly string[], env: Record<string, string | undefined>) => number;
 *   env?: Record<string, string | undefined>;
 *   failedSpecs?: () => string[];
 * }} options
 * @returns {{ status: number; recovered: string[]; stillFailing: string[]; lines: string[] }}
 */
export function runE2eSpecs(specs, options) {
  const base = ['test', '--config', 'config/playwright.config.ts'];
  const env = options.env ?? {};
  const status = options.run([...base, ...specs], env);
  if (status === 0 || !options.retryFailed) {
    return { status, recovered: [], stillFailing: [], lines: [] };
  }
  const failed = options.failedSpecs?.() ?? [];
  if (failed.length === 0) {
    return {
      status,
      recovered: [],
      stillFailing: [],
      lines: ['冒烟端到端没过，但报告里找不到没过的文件，不重跑'],
    };
  }
  const retry = retryFailedSmoke(failed, (spec) =>
    options.run([...base, '--workers=1', spec], env),
  );
  return {
    status: retry.passed ? 0 : 1,
    recovered: retry.recovered,
    stillFailing: retry.stillFailing,
    lines: retry.lines,
  };
}

/**
 * 读 Playwright JSON 报告，取没过的端到端文件；报告没写成或读不懂时给空。
 * @param {string} file
 * @returns {string[]}
 */
function readFailedSpecs(file) {
  if (!existsSync(file)) return [];
  try {
    return failedSpecsFromReport(JSON.parse(readFileSync(file, 'utf8')));
  } catch {
    return [];
  }
}

/**
 * 测试版冒烟端到端：串行跑，没过的文件按文件单独重跑一次，重跑过算过。
 * @param {readonly string[]} smoke
 */
function runSmoke(smoke) {
  const dir = mkdtempSync(join(tmpdir(), 'feng-smoke-'));
  const reportFile = join(dir, 'report.json');
  const env = { ...smokeRunEnv(envWithLocalBin()), PLAYWRIGHT_JSON_OUTPUT_FILE: reportFile };
  console.log(
    `冒烟端到端：串行跑（FENG_E2E_WORKERS=${env['FENG_E2E_WORKERS']}），没过的文件按文件单独重跑一次`,
  );
  let result;
  try {
    result = runE2eSpecs(smoke, {
      retryFailed: true,
      env,
      run: (args, runEnv) => runStatus('playwright', args, runEnv),
      failedSpecs: () => readFailedSpecs(reportFile),
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  for (const line of result.lines) console.log(line);
  if (result.status !== 0) process.exit(result.status);
}

/**
 * 测试版出包只跑提交时查不到的两样：受影响的类型检查（跨文件牵连）和冒烟端到端（整个程序装起来主流程通不通）。
 * 代码规范、格式、单测每次提交时已由提交钩子和卡的验收命令查过，出包时不再重查（避免大批量提交出包时重复检查耗时过长：
 * 两天 533 个提交攒成一次出包，重查 744 个文件花了十几分钟）。改过的端到端用例文件也不再一并带上，只跑冒烟组。
 */
function runTestBuildChecks(base) {
  const { source, files: changed } = changedForTestBuild(base);
  const plan = planTestBuildChecks(changed);
  const smoke = plan.e2eSpecs.filter((spec) => SMOKE_E2E.includes(spec));
  console.log(`起点（测试版增量）：${source}，共 ${changed.length} 个变动文件`);
  console.log(
    `类型检查：${plan.tsconfigs.length === 0 ? '跳过（无 TS/JS 改动）' : `跑 ${plan.tsconfigs.length} 份：${plan.tsconfigs.join('、')}`}`,
  );
  console.log('代码规范、格式、单测：提交时已查过，测试版不重查');
  console.log(
    `端到端：${smoke.length === 0 ? '不用跑' : `冒烟 ${smoke.length} 份：${smoke.join('、')}`}`,
  );
  console.log(
    `泄漏检查：${plan.leakCheck ? '跑（改到了它装卸的插件后端、插件宿主或检查脚本）' : '不用跑'}`,
  );

  for (const tsconfig of plan.tsconfigs) {
    run('tsc', ['-p', tsconfig, '--noEmit']);
  }
  if (plan.leakCheck) {
    run('node', ['scripts/verify-leak.mjs']);
  }
  if (smoke.length > 0) {
    runSmoke(smoke);
  }
}

function main() {
  // PATH 上两个 Node：Marvis 自带的排前面时先停下，别拿错版本出包、跑检查。
  assertNotMarvisNode();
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
  const base = process.argv.includes('--全部')
    ? null
    : lastReleaseCommit({ repoDir: releaseRepoDir() });

  if (process.argv.includes('--只列')) {
    const { source, files } = changedForTestBuild(base);
    console.log(`起点：${source}，共 ${files.length} 个变动文件`);
    for (const file of files) console.log(file);
    return;
  }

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
  if (e2e.specs.length > 0) {
    // 正式发布那条路不变：一次跑完，失败直接判不过，不重跑。
    const { status } = runE2eSpecs(e2e.specs, {
      retryFailed: false,
      run: (args) => runStatus('playwright', args),
    });
    if (status !== 0) process.exit(status);
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) main();
