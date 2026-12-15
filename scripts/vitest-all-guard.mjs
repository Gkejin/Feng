// 根目录 vitest.config.ts 用的全量保护：在仓库根直接 `npx vitest run` 却没给文件过滤时，十有八九是
// `$(git grep …)` 之类算出了空清单，结果把两千多条单测全跑一遍、占住机器好几分钟。没设 FENG_ALL_UNITS=1
// 就当场报错退出；真要全跑设这个变量。全量单测平时交云端 full-check，本机合并用 `npx pnpm 合并前检查 <分支>`。

/** 后面跟一个值的选项：值不算文件过滤。 */
const VALUE_FLAGS = new Set([
  '--config',
  '-c',
  '--root',
  '-r',
  '--dir',
  '--project',
  '--exclude',
  '--reporter',
  '--outputFile',
  '--testNamePattern',
  '-t',
  '--pool',
  '--environment',
  '--maxWorkers',
  '--minWorkers',
  '--shard',
  '--mode',
  '--testTimeout',
  '--hookTimeout',
  '--sequence.seed',
  '--retry',
  '--bail',
  '--coverage.provider',
  '--coverage.reportsDirectory',
]);

/** 不是「跑一遍单测」的子命令，或自己带了范围的（related 要给文件），不拦。 */
const OTHER_COMMANDS = new Set(['watch', 'dev', 'related', 'bench', 'list', 'init', 'typecheck']);

export const ALL_UNITS_ENV = 'FENG_ALL_UNITS';
export const ALL_UNITS_HINT =
  '没给要跑的单测文件：全量单测交云端跑，本机用 npx pnpm 合并前检查 <分支>；真要全跑设 FENG_ALL_UNITS=1';

/**
 * 这次调用会不会不带过滤跑完全部单测。args 是 vitest 命令行参数（不含 node 和 vitest 本身）；
 * interactive 为真且没写 run、--run 时 vitest 进监视模式，不算。--changed 自己带范围，算有过滤。
 */
export function runsAllUnits(args, { interactive = false } = {}) {
  const positional = [];
  let explicitRun = false;
  for (let i = 0; i < args.length; i += 1) {
    const arg = String(args[i]);
    if (arg === '--run') explicitRun = true;
    else if (arg === '--watch' || arg === '-w') return false;
    else if (arg === '--changed' || arg.startsWith('--changed=')) return false;
    else if (VALUE_FLAGS.has(arg)) i += 1;
    else if (!arg.startsWith('-')) positional.push(arg);
  }
  const [first, ...rest] = positional;
  if (first !== undefined && OTHER_COMMANDS.has(first)) return false;
  const filters = first === 'run' ? rest : positional;
  if (filters.length > 0) return false;
  return first === 'run' || explicitRun || !interactive;
}

/** 根配置里调：会全跑又没设 FENG_ALL_UNITS=1 就抛错（vitest 收到后报错退出）。 */
export function assertUnitFilter({
  argv = process.argv,
  env = process.env,
  interactive = Boolean(process.stdout.isTTY) && env['CI'] === undefined,
} = {}) {
  if (env[ALL_UNITS_ENV] === '1') return;
  if (!runsAllUnits(argv.slice(2), { interactive })) return;
  throw new Error(ALL_UNITS_HINT);
}
