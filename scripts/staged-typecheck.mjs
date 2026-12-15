// 提交钩子里的类型检查：暂存了 .ts/.tsx 时，按 package.json 的 typecheck 工程清单逐个跑 tsc。
// 工程清单只认 typecheck 那一处，这里不另抄（原先 .githooks/pre-commit 另抄过一份，漏了 tsconfig.preload.json）。
// 共用工作区里别人没暂存的改动也会让 tsc 报错：报错文件都不在这次暂存里、且工作区有没暂存的改动，
// 只提醒不挡；报错落在这次暂存的文件上，或落在工作区和仓库一样的文件上（错就在已提交的代码里），照挡。
// lint-staged 调它时不带文件参数，暂存清单这里自己从 git 取，免得文件多时被拆成几批、tsc 跑几遍。
// 快慢：各工程带增量缓存（node_modules/.cache/feng-typecheck/，只在本机、不进仓库），4 个一起跑。
// 不带缓存时根工程忙机上一份就要 70 秒，带上后七八秒；一次提交整份清单热跑约十几秒。

import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import process from 'node:process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const repoRoot = dirname(dirname(fileURLToPath(import.meta.url)));

/** package.json 的 typecheck 脚本里的 -p 工程清单。 */
export function typecheckProjects(typecheckScript) {
  return [...String(typecheckScript).matchAll(/-p (\S+)/gu)].map((match) => match[1]);
}

/** tsc 输出里报错的文件（相对仓库根、正斜杠、去重）。 */
export function errorFilesOf(output) {
  const files = new Set();
  for (const line of String(output).split(/\r?\n/u)) {
    const match = /^([^(: ]+\.(?:ts|tsx|mts|cts))\(\d+,\d+\): error /u.exec(line);
    if (match !== null) files.add(match[1].replaceAll('\\', '/').replace(/^\.\//u, ''));
  }
  return [...files];
}

/**
 * 这些报错挡不挡：在暂存里的、暂存区和仓库不一样的、或工作区和仓库一样（错在已提交的代码里）的都挡；
 * 只落在别人工作区没暂存的改动里的不挡。有错却认不出文件也挡。
 */
export function blockingOf(errorFiles, { staged, hasStagedChange, isTrackedClean }) {
  if (errorFiles.length === 0) return { block: true, warn: [] };
  const warn = [];
  let block = false;
  for (const file of errorFiles) {
    if (staged.includes(file) || hasStagedChange(file) || isTrackedClean(file)) block = true;
    else warn.push(file);
  }
  return { block, warn };
}

function git(args) {
  return spawnSync('git', ['-c', 'core.quotepath=false', ...args], {
    cwd: repoRoot,
    encoding: 'utf8',
  });
}

/** 同时跑几个 tsc：再多机器忙时反而慢，几个会话一起提交也不至于把处理器占满。 */
const PARALLEL = 4;
const CACHE_DIR = join(repoRoot, 'node_modules', '.cache', 'feng-typecheck');

/** 一个工程的增量缓存文件名：路径里的斜杠换成 __。 */
export function buildInfoName(project) {
  return `${project.replaceAll(/[\\/]/gu, '__')}.tsbuildinfo`;
}

/** 跑一个工程的 tsc，带增量缓存；回 { status, output }。 */
function checkProject(tsc, project) {
  return new Promise((resolve) => {
    const child = spawn(
      process.execPath,
      [
        tsc,
        '-p',
        project,
        '--noEmit',
        '--incremental',
        '--tsBuildInfoFile',
        join(CACHE_DIR, buildInfoName(project)),
      ],
      { cwd: repoRoot },
    );
    let output = '';
    child.stdout.on('data', (chunk) => (output += String(chunk)));
    child.stderr.on('data', (chunk) => (output += String(chunk)));
    child.on('close', (status) => resolve({ status, output }));
  });
}

async function main() {
  const staged = execFileSync(
    'git',
    ['-c', 'core.quotepath=false', 'diff', '--cached', '--name-only', '--diff-filter=ACM'],
    { cwd: repoRoot, encoding: 'utf8' },
  )
    .split(/\r?\n/u)
    .filter((file) => /\.(?:ts|tsx)$/u.test(file));
  if (staged.length === 0) return 0;
  const pkg = JSON.parse(readFileSync(join(repoRoot, 'package.json'), 'utf8'));
  const tsc = createRequire(join(repoRoot, 'package.json')).resolve('typescript/bin/tsc');
  mkdirSync(CACHE_DIR, { recursive: true });
  const projects = typecheckProjects(pkg.scripts?.typecheck);
  const results = new Array(projects.length);
  let next = 0;
  const worker = async () => {
    while (next < projects.length) {
      const at = next;
      next += 1;
      results[at] = await checkProject(tsc, projects[at]);
    }
  };
  await Promise.all(Array.from({ length: Math.min(PARALLEL, projects.length) }, worker));
  const failed = results.some((result) => result.status !== 0);
  const output = results
    .filter((result) => result.status !== 0)
    .map((result) => result.output)
    .join('');
  if (!failed) return 0;
  const { block, warn } = blockingOf(errorFilesOf(output), {
    staged,
    hasStagedChange: (file) => git(['diff', '--cached', '--quiet', '--', file]).status !== 0,
    isTrackedClean: (file) =>
      git(['ls-files', '--error-unmatch', '--', file]).status === 0 &&
      git(['diff', '--quiet', '--', file]).status === 0,
  });
  process.stdout.write(output);
  if (block) {
    console.error('类型检查没过，提交已拦下（npx pnpm typecheck 看详情）');
    return 1;
  }
  console.warn(
    `警告：类型检查有错，但错误文件都没在本次暂存里且有未暂存改动（别人正在改），本次不拦：${warn.join(' ')}`,
  );
  return 0;
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = await main();
}
