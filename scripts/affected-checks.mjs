#!/usr/bin/env node
/**
 * 出发布的整轮检查：只跑这次改动影响到的测试。
 * 类型、规范、编译每次全跑（几分钟）；单测用 vitest --changed 顺着 import 找；端到端按每份测试文件第一行「// 覆盖：」选。
 * 起点是上一次出发布的提交（「发布」里更新清单记着），这之后的改动都算。本机从不全跑端到端（用户 2026-12-01：
 * 「我说了多少次，禁止这样」）：改到人人都用的部分（内核、外壳、契约、配置……）只加跑一小组冒烟用例 SMOKE_E2E，
 * 登记「全部」的用例也只在冒烟组里的才跑。全量交给推到 GitHub 后的自动检查。
 * 用法：node scripts/affected-checks.mjs [--全部 | --测试版]；--测试版 不重新编译（出包前刚编过）、端到端只跑冒烟组；node scripts/affected-checks.mjs --只查登记（lint 用：每份端到端都登记了覆盖）。
 */
import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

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
  /^scripts\/(?:check-|scan-secrets|gen-code-docs|public-gate|third-party-licenses|affected-checks)/u,
  /^config\/(?:\.secrets-allow|\.stylelintrc\.json|eslint\.config\.js|\.prettierrc|\.prettierignore)$/u,
  /^(?:LICENSE|THIRD_PARTY_[A-Z_]+\.md|\.gitignore|\.nvmrc)$/u,
];
/** 单测不靠 import 读到的东西（配置、脚本、清单）：改了就全跑单测。 */
const UNIT_FULL = [
  /^config\//u,
  /^package\.json$/u,
  /^pnpm-lock\.yaml$/u,
  /^scripts\//u,
  /^tests\/unit\/helpers\//u,
];

/**
 * 改动落在哪一块：none 不影响端到端；all 全跑；否则是一个路径前缀，登记了它的端到端才跑。
 * @param {string} file 相对仓库根、用 / 分隔
 */
export function e2eUnitOf(file) {
  if (NO_E2E.some((pattern) => pattern.test(file))) return 'none';
  if (file.startsWith(`${E2E_DIR}/`) && file.endsWith('.spec.ts')) return file;
  const parts = file.split('/');
  if (parts[0] === 'plugins' && parts.length > 2 && !CORE_PLUGINS.has(parts[1]))
    return `plugins/${parts[1]}`;
  if (file.startsWith('apps/ui/src/components/') && parts.length > 5 && UI_AREAS.has(parts[4])) {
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
  return changed.some((file) => UNIT_FULL.some((pattern) => pattern.test(file)));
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

function run(command, args) {
  console.log(`$ ${[command, ...args].join(' ')}`);
  const result = spawnSync(command, args, {
    cwd: ROOT,
    stdio: 'inherit',
    shell: process.platform === 'win32',
  });
  if (result.status !== 0) process.exit(result.status ?? 1);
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
  const base = process.argv.includes('--全部') ? null : lastReleaseCommit();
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
  const testBuild = process.argv.includes('--测试版');
  if (!testBuild) run('pnpm', ['run', 'build']);
  const specs = testBuild ? (e2e.specs.length > 0 ? [...SMOKE_E2E] : []) : e2e.specs;
  if (specs.length > 0)
    run('playwright', ['test', '--config', 'config/playwright.config.ts', ...specs]);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) main();
