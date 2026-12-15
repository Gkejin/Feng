// 提交钩子里的类型检查：暂存了 .ts/.tsx 时，按 package.json 的 typecheck 工程清单逐个跑 tsc。
// 工程清单只认 typecheck 那一处，这里不另抄（原先 .githooks/pre-commit 另抄过一份，漏了 tsconfig.preload.json）。
// 共用工作区里别人没暂存的改动也会让 tsc 报错：报错文件都不在这次暂存里、且工作区有没暂存的改动，
// 只提醒不挡；报错落在这次暂存的文件上，或落在工作区和仓库一样的文件上（错就在已提交的代码里），照挡。
// lint-staged 调它时不带文件参数，暂存清单这里自己从 git 取，免得文件多时被拆成几批、tsc 跑几遍。

import { execFileSync, spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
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

function main() {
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
  let output = '';
  let failed = false;
  for (const project of typecheckProjects(pkg.scripts?.typecheck)) {
    const run = spawnSync(process.execPath, [tsc, '-p', project, '--noEmit'], {
      cwd: repoRoot,
      encoding: 'utf8',
    });
    output += (run.stdout ?? '') + (run.stderr ?? '');
    if (run.status !== 0) {
      failed = true;
      break;
    }
  }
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
  process.exit(main());
}
