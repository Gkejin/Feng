// 合并前检查：主会话每合一个分支前跑 `npx pnpm 合并前检查 <分支>`（不给分支就查当前分支）。
// 按 `git diff --name-only main...<分支>` 算这条分支改到的文件，只跑和它们有关的几样：
//   类型检查（改了 .ts/.tsx、tsconfig 或 package.json；各工程带增量缓存、4 个一起跑）
//   样式（改了 css：apps/ui/src、plugins 下的跑 stylelint，css/ts/tsx 跑样式令牌检查）
//   代码结构文档（改到应用、包、插件、工具或功能文件、代码结构页：gen-code-docs --check）
//   功能文件（改了 docs/功能/ 或 tests/e2e/：check-feature-docs）
//   端到端覆盖登记（改了 tests/e2e/：affected-checks --只查登记）
//   eslint、格式（改到的代码文件）
//   界面文案（应用、契约、插件源码里改到的非测试文件：check-copy --files）
//   插件边界单测（改了插件 .mjs 跑导入边界、插件依赖、插件边界三份；插件界面或外壳 main.ts 跑外壳放行）
//   外壳本体范围（改了 apps/shell/src 第一层或 apps/ui/src/components：check-shell-scope）
//   相关单测（改到的代码文件：vitest related）
// 提交钩子只剩私人路径和密钥扫描（做错收不回），这几样原来在钩子里，2026-12-15 挪到这里。
// 查的是分支检出所在的那份工作副本（主仓或 git worktree），用它自己的脚本和依赖；分支没检出在任何地方就报错。
// 全过退出 0；不过列出哪项、哪些文件，退出 1。提交时不查这些（用户不要提交钩子），合并前一次查齐。

import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';
import process from 'node:process';
import { pathToFileURL } from 'node:url';

const BASE = 'main';
/** 同时跑几个 tsc：再多机器忙时反而慢。 */
const PARALLEL = 4;

/** package.json 的 typecheck 脚本里的 -p 工程清单（工程清单只认那一处）。 */
export function typecheckProjects(typecheckScript) {
  return [...String(typecheckScript).matchAll(/-p (\S+)/gu)].map((match) => match[1]);
}

/** tsc 输出里报错的文件（正斜杠、去重）。 */
export function errorFilesOf(output) {
  const files = new Set();
  for (const line of String(output).split(/\r?\n/u)) {
    const match = /^([^(: ]+\.(?:ts|tsx|mts|cts))\(\d+,\d+\): error /u.exec(line);
    if (match !== null) files.add(match[1].replaceAll('\\', '/').replace(/^\.\//u, ''));
  }
  return [...files];
}

/** 一个工程的增量缓存文件名：路径里的斜杠换成 __。 */
export function buildInfoName(project) {
  return `${project.replaceAll(/[\\/]/gu, '__')}.tsbuildinfo`;
}

/** `git worktree list --porcelain` 里检出着这条分支的那份目录；没有返回 null。 */
export function worktreeOf(porcelain, branch) {
  let dir = null;
  for (const line of String(porcelain).split(/\r?\n/u)) {
    if (line.startsWith('worktree ')) dir = line.slice('worktree '.length);
    else if (line === `branch refs/heads/${branch}`) return dir;
  }
  return null;
}

const CODE = /\.(?:ts|tsx|mts|cts|mjs|js|cjs)$/u;

/** 改到的文件 → 要跑哪几项、各带哪些文件（existing 是工作副本里还在的那些，删掉的不传给工具）。 */
/** 三份插件静态单测要扫整个插件目录、跑 ESLint，忙机上单例超过默认 30 秒，放宽到 120 秒。 */
export const PLUGIN_BOUNDARY_TESTS = [
  'tests/unit/plugin-server-import-boundary.test.ts',
  'tests/unit/o3-plugin-deps.test.ts',
  'tests/unit/plugin-boundaries.test.ts',
];
export const SHELL_ALLOWED_OPS = 'tests/unit/shell-allowed-ops.test.ts';

/** 文案检查的源码范围：和全仓扫描同一口径，跳过 .test./.spec. 文件。 */
const COPY_SOURCE =
  /^(?:apps\/ui\/src|apps\/shell|apps\/base\/src|packages\/contracts\/src|plugins)\/.*\.(?:mjs|ts|tsx)$/u;

export function selectChecks(changed, existing = changed) {
  const has = (test) => changed.some(test);
  const css = existing.filter((file) => file.endsWith('.css'));
  const checks = [];
  const lintable = existing.filter((file) => CODE.test(file));
  if (lintable.length > 0) {
    checks.push({ id: 'eslint', files: lintable });
    checks.push({ id: 'prettier', files: lintable });
  }
  const copy = existing.filter(
    (file) => COPY_SOURCE.test(file) && !/\.(?:test|spec)\.[^/]+$/u.test(file),
  );
  if (copy.length > 0) checks.push({ id: 'copy', files: copy });
  const staticTests = [];
  if (has((file) => /^plugins\/.*\.mjs$/u.test(file))) staticTests.push(...PLUGIN_BOUNDARY_TESTS);
  if (
    has(
      (file) =>
        /^plugins\/[^/]+\/client\/.*\.(?:ts|tsx)$/u.test(file) || file === 'apps/shell/main.ts',
    )
  )
    staticTests.push(SHELL_ALLOWED_OPS);
  if (staticTests.length > 0) checks.push({ id: 'static-tests', files: staticTests });
  if (
    has(
      (file) =>
        /^apps\/shell\/src\/[^/]+\.ts$/u.test(file) || file.startsWith('apps/ui/src/components/'),
    )
  )
    checks.push({ id: 'shell-scope', files: [] });
  if (
    has(
      (file) =>
        /\.(?:ts|tsx|mts|cts)$/u.test(file) ||
        /(?:^|\/)tsconfig[^/]*\.json$/u.test(file) ||
        /(?:^|\/)package\.json$/u.test(file),
    )
  )
    checks.push({ id: 'typecheck', files: [] });
  const lintCss = css.filter((file) => /^(?:apps\/ui\/src|plugins)\//u.test(file));
  if (lintCss.length > 0) checks.push({ id: 'stylelint', files: lintCss });
  const tokenFiles = existing.filter(
    // 和 check-tokens 的扫描范围一致：只查界面和插件里的样式与组件，测试文件不算。
    (file) =>
      /^(?:apps\/ui\/src|plugins)\//u.test(file) &&
      /\.(?:css|ts|tsx)$/u.test(file) &&
      !/\.test\.tsx?$/u.test(file),
  );
  if (css.length > 0 || tokenFiles.length > 0) checks.push({ id: 'tokens', files: tokenFiles });
  if (
    has(
      (file) =>
        /^(?:apps|packages|plugins|tools)\//u.test(file) ||
        file.startsWith('docs/功能/') ||
        file.startsWith('docs/代码结构/'),
    )
  )
    checks.push({ id: 'code-docs', files: [] });
  if (has((file) => file.startsWith('docs/功能/') || file.startsWith('tests/e2e/')))
    checks.push({ id: 'feature-docs', files: [] });
  if (has((file) => file.startsWith('tests/e2e/'))) checks.push({ id: 'e2e-cover', files: [] });
  // vitest 和 vite 的配置文件在 vitest 的 forceRerunTriggers 里：传给 related 就会重跑全部单测，不传。
  const code = existing.filter(
    (file) =>
      CODE.test(file) &&
      !file.startsWith('tests/e2e/') &&
      !/(?:^|\/)(?:vitest|vite)\.config\.[^/]+$/u.test(file),
  );
  if (code.length > 0) checks.push({ id: 'units', files: code });
  return checks;
}

export const CHECK_NAMES = {
  eslint: 'eslint',
  prettier: '格式（prettier）',
  copy: '界面文案',
  'static-tests': '插件边界单测',
  'shell-scope': '外壳本体范围',
  typecheck: '类型检查',
  stylelint: '样式规范（stylelint）',
  tokens: '样式令牌',
  'code-docs': '代码结构文档',
  'feature-docs': '功能文件',
  'e2e-cover': '端到端覆盖登记',
  units: '相关单测',
};

/** 单测输出里没过的测试文件。 */
export function failedTestFilesOf(output) {
  const files = new Set();
  for (const line of String(output).split(/\r?\n/u)) {
    const match = /^\s*FAIL\s+(\S+\.(?:test|spec)\.[cm]?[jt]sx?)/u.exec(line);
    if (match !== null) files.add(match[1].replaceAll('\\', '/'));
  }
  return [...files];
}

function git(cwd, args) {
  return execFileSync('git', ['-c', 'core.quotepath=false', ...args], {
    cwd,
    encoding: 'utf8',
  }).trim();
}

/** 跑一个命令，回 { status, output }；npx 在 Windows 上要经 shell，参数逐个加引号。 */
function run(cwd, command, args) {
  const shell = process.platform === 'win32' && command === 'npx';
  const result = spawnSync(
    shell ? [command, ...args.map((arg) => `"${arg}"`)].join(' ') : command,
    shell ? [] : args,
    { cwd, encoding: 'utf8', shell, maxBuffer: 64 * 1024 * 1024 },
  );
  return { status: result.status ?? 1, output: `${result.stdout ?? ''}${result.stderr ?? ''}` };
}

async function typecheck(cwd) {
  const pkg = JSON.parse(readFileSync(join(cwd, 'package.json'), 'utf8'));
  const tsc = createRequire(join(cwd, 'package.json')).resolve('typescript/bin/tsc');
  const cache = join(cwd, 'node_modules', '.cache', 'feng-typecheck');
  mkdirSync(cache, { recursive: true });
  const projects = typecheckProjects(pkg.scripts?.typecheck);
  const results = [];
  let next = 0;
  const one = (project) =>
    new Promise((done) => {
      const child = spawn(
        process.execPath,
        [
          tsc,
          '-p',
          project,
          '--noEmit',
          '--incremental',
          '--tsBuildInfoFile',
          join(cache, buildInfoName(project)),
        ],
        { cwd },
      );
      let output = '';
      child.stdout.on('data', (chunk) => (output += String(chunk)));
      child.stderr.on('data', (chunk) => (output += String(chunk)));
      child.on('close', (status) => done({ project, status, output }));
    });
  const worker = async () => {
    while (next < projects.length) {
      const project = projects[next];
      next += 1;
      results.push(await one(project));
    }
  };
  await Promise.all(Array.from({ length: Math.min(PARALLEL, projects.length) }, worker));
  const failed = results.filter((result) => result.status !== 0);
  const output = failed.map((result) => result.output).join('');
  return {
    ok: failed.length === 0,
    files: errorFilesOf(output),
    output,
    note: failed.length === 0 ? '' : `没过的工程：${failed.map((r) => r.project).join('、')}`,
  };
}

/** 入口指进 dist/ 却没编译的 workspace 包：单测 import 它们就整套加载失败，先报出来。 */
export function unbuiltPackages(cwd) {
  const missing = [];
  const root = join(cwd, 'packages');
  if (!existsSync(root)) return missing;
  for (const name of readdirSync(root)) {
    const manifest = join(root, name, 'package.json');
    if (!existsSync(manifest)) continue;
    const main = JSON.parse(readFileSync(manifest, 'utf8')).main;
    if (typeof main === 'string' && main.startsWith('dist/') && !existsSync(join(root, name, main)))
      missing.push(`packages/${name}`);
  }
  return missing;
}

async function runCheck(cwd, check) {
  if (check.id === 'typecheck') return typecheck(cwd);
  let result;
  let files = [];
  if (check.id === 'eslint') {
    result = run(cwd, 'npx', [
      'eslint',
      '-c',
      'config/eslint.config.js',
      '--no-warn-ignored',
      ...check.files,
    ]);
    files = check.files.filter((file) =>
      result.output.replaceAll('\\', '/').includes(file.replaceAll('\\', '/')),
    );
  } else if (check.id === 'prettier') {
    result = run(cwd, 'npx', [
      'prettier',
      '--config',
      'config/.prettierrc',
      '--ignore-path',
      'config/.prettierignore',
      '--check',
      ...check.files,
    ]);
    files = check.files.filter((file) => result.output.includes(file));
  } else if (check.id === 'copy') {
    result = run(cwd, process.execPath, ['scripts/check-copy.mjs', '--files', ...check.files]);
    files = check.files.filter((file) => result.output.includes(file));
  } else if (check.id === 'static-tests') {
    const timeout = PLUGIN_BOUNDARY_TESTS.some((test) => check.files.includes(test))
      ? ['--testTimeout=120000']
      : [];
    result = run(cwd, 'npx', [
      'vitest',
      'run',
      '--config',
      'config/vitest.config.ts',
      '--coverage=false',
      ...timeout,
      ...check.files,
    ]);
    files = failedTestFilesOf(result.output);
  } else if (check.id === 'shell-scope') {
    result = run(cwd, process.execPath, ['scripts/check-shell-scope.mjs']);
  } else if (check.id === 'stylelint') {
    result = run(cwd, 'npx', [
      'stylelint',
      '--config',
      'config/.stylelintrc.json',
      '--allow-empty-input',
      ...check.files,
    ]);
    files = check.files.filter((file) => result.output.includes(file));
  } else if (check.id === 'tokens') {
    result = run(cwd, process.execPath, ['scripts/check-tokens.mjs', '--staged', ...check.files]);
    files = check.files.filter((file) => result.output.replaceAll('\\', '/').includes(file));
  } else if (check.id === 'code-docs') {
    result = run(cwd, process.execPath, ['scripts/gen-code-docs.mjs', '--check']);
    files = [...result.output.matchAll(/^(?:缺|过期|多出) (\S+)/gmu)].map(
      (match) => `docs/代码结构/${match[1]}`,
    );
  } else if (check.id === 'feature-docs') {
    result = run(cwd, process.execPath, ['scripts/check-feature-docs.mjs']);
  } else if (check.id === 'e2e-cover') {
    result = run(cwd, process.execPath, ['scripts/affected-checks.mjs', '--只查登记']);
  } else {
    const unbuilt = unbuiltPackages(cwd);
    if (unbuilt.length > 0)
      return {
        ok: false,
        files: unbuilt,
        output: '',
        note: '这几个包没编译，单测加载不了：先在这份工作副本里跑 npx pnpm build',
      };
    result = run(cwd, 'npx', [
      'vitest',
      'related',
      '--config',
      'config/vitest.config.ts',
      '--coverage=false',
      '--passWithNoTests',
      '--run',
      ...check.files,
    ]);
    files = failedTestFilesOf(result.output);
  }
  return { ok: result.status === 0, files, output: result.output, note: '' };
}

/** 输出末尾几行，不过时带上，省得再单跑一遍才知道错在哪。 */
function tail(text, lines = 30) {
  return String(text).trimEnd().split(/\r?\n/u).slice(-lines).join('\n');
}

async function main() {
  const args = process.argv.slice(2);
  const here = process.cwd();
  const branch =
    args.find((arg) => !arg.startsWith('-')) ?? git(here, ['branch', '--show-current']);
  if (branch === '' || branch === BASE) {
    console.error(`要给分支名：npx pnpm 合并前检查 <分支>（查的是它和 ${BASE} 的差别）`);
    return 1;
  }
  const dir = worktreeOf(git(here, ['worktree', 'list', '--porcelain']), branch);
  if (dir === null) {
    console.error(
      `分支 ${branch} 没检出在任何工作副本里：先 git worktree add <目录> ${branch} 再查`,
    );
    return 1;
  }
  const cwd = resolve(dir);
  const changed = git(cwd, ['diff', '--name-only', `${BASE}...${branch}`])
    .split(/\r?\n/u)
    .filter(Boolean);
  const dirty = git(cwd, ['status', '--porcelain']);
  console.log(`合并前检查：${branch}（${cwd}），比 ${BASE} 改了 ${changed.length} 个文件`);
  if (dirty !== '') console.warn('提醒：这份工作副本里还有没提交的改动，查的是工作区现状');
  const existing = changed.filter((file) => existsSync(join(cwd, file)));
  const checks = selectChecks(changed, existing);
  if (checks.length === 0) {
    console.log('改到的文件不归这几项管，没什么要查的。');
    return 0;
  }
  const started = Date.now();
  const failures = [];
  for (const check of checks) {
    const name = CHECK_NAMES[check.id];
    const at = Date.now();
    const result = await runCheck(cwd, check);
    const seconds = ((Date.now() - at) / 1000).toFixed(1);
    console.log(`${result.ok ? '过' : '没过'}  ${name}（${seconds} 秒）`);
    if (!result.ok) {
      failures.push({ name, ...result });
      console.log(tail(result.output));
    }
  }
  const total = ((Date.now() - started) / 1000).toFixed(1);
  if (failures.length === 0) {
    console.log(`全过：${checks.length} 项，共 ${total} 秒`);
    return 0;
  }
  console.error(`\n没过 ${failures.length} 项（共 ${total} 秒）：`);
  for (const failure of failures) {
    const where = failure.files.length > 0 ? failure.files.join('、') : '见上面的输出';
    console.error(`- ${failure.name}：${where}${failure.note === '' ? '' : `（${failure.note}）`}`);
  }
  return 1;
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = await main();
}
