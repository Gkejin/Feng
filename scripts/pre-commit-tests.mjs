#!/usr/bin/env node
/**
 * 提交前只跑这次暂存文件碰到的单测（lint-staged 每次提交调用一次，典型一次 5–10 秒）。
 * 映射：plugins/、apps/、packages/ 下按所在单元（前两段目录）跑那个目录的单测；tests/unit 下的测试文件直接跑它自己，
 * 同一目录里共用的 helpers、global-setup 改了才全跑；scripts/ 下按文件名对应的 tests/unit/<同名>.test.ts 跑，找不到就不跑；
 * 只有 config/、package.json、pnpm-lock.yaml 这类单测不靠 import 读到的改动才全跑；
 * config/lint-staged.config.mjs 例外：它只影响提交前单测自己，只跑 tests/unit/pre-commit-tests.test.ts。
 * 没有相关文件时什么都不跑、直接退出 0；vitest 非零就非零退出，把提交拦下。
 * 用法：node scripts/pre-commit-tests.mjs
 */
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const UNIT_DIR = 'tests/unit';
/** 文件名里算单测的写法，和 config/vitest.config.ts 的 include 一致。 */
const UNIT_FILE = /\.test\.[cm]?[jt]sx?$/u;
/** 交给 vitest related 的代码文件后缀。 */
const CODE_FILE = /\.(?:ts|tsx|mjs|cjs)$/iu;
/** 单测不靠 import 读到的东西：改了就全跑。 */
const FULL_UNIT = [/^config\//u, /^package\.json$/u, /^pnpm-lock\.yaml$/u];
/** 改 lint-staged 配置只动到提交前单测自己：只跑它的单测，别把全仓单测拉起来。 */
const LINT_STAGED_CONFIG = 'config/lint-staged.config.mjs';
const SELF_UNIT_TEST = UNIT_DIR + '/pre-commit-tests.test.ts';
/** 一个子目录一个单元的三类：按单元目录跑。 */
const UNITS = new Set(['apps', 'packages', 'plugins']);

/** tests/unit 下有没有这份单测。 */
function unitTestExists(file) {
  return existsSync(join(ROOT, file));
}

/**
 * 一个暂存文件该跑哪些单测：'full' 全跑，'none' 不用跑，否则是 vitest 的过滤路径。
 * @param {string} file 相对仓库根、用 / 分隔
 * @param {(file: string) => boolean} hasTest 判断 tests/unit 下有没有这份单测
 */
export function unitTargetOf(file, hasTest = unitTestExists) {
  // lint-staged 配置例外：放在 config/ 全跑规则前面，提交它自己不再拉起全仓单测。
  if (file === LINT_STAGED_CONFIG) return SELF_UNIT_TEST;
  if (FULL_UNIT.some((pattern) => pattern.test(file))) return 'full';
  const parts = file.split('/');
  const top = parts[0] ?? '';
  if (top === 'tests' && parts[1] === 'unit') {
    // 点名的单测只跑它自己；helpers、global-setup 这类被很多单测共用，改了全跑。
    return UNIT_FILE.test(file) ? file : 'full';
  }
  if (UNITS.has(top) && parts.length > 2) return `${top}/${parts[1]}`;
  if (top === 'scripts' && parts.length > 1) {
    // 脚本的单测按同名认：scripts/a-b.mjs → tests/unit/a-b.test.ts。
    const base = (parts.at(-1) ?? '').replace(/\.[^.]+$/u, '');
    const candidate = `${UNIT_DIR}/${base}.test.ts`;
    return hasTest(candidate) ? candidate : 'none';
  }
  return 'none';
}

/**
 * 这次提交要跑哪些：full 全跑（targets 为空），否则 targets 是 vitest 的过滤路径，空数组表示不用跑。
 * @param {readonly string[]} changed
 * @param {(file: string) => boolean} hasTest
 */
export function planUnitRun(changed, hasTest = unitTestExists) {
  const targets = changed.map((file) => unitTargetOf(file, hasTest));
  if (targets.includes('full')) return { full: true, targets: [] };
  return {
    full: false,
    targets: [...new Set(targets.filter((target) => target !== 'none'))].sort(),
  };
}

/** 本次暂存的改动文件（新增、复制、改名），相对仓库根。 */
function stagedFiles() {
  const result = spawnSync(
    'git',
    ['-c', 'core.quotepath=false', 'diff', '--cached', '--name-only', '--diff-filter=ACM'],
    { cwd: ROOT, encoding: 'utf8' },
  );
  if (result.status !== 0) {
    console.error('取暂存文件失败：git diff --cached 非零退出');
    if (result.stderr.trim() !== '') console.error(result.stderr.trim());
    process.exit(result.status ?? 1);
  }
  return result.stdout
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean);
}

/** 把文件名统一成仓库内、正斜杠的相对路径。 */
function repoRelative(file) {
  const absolute = resolve(ROOT, file);
  const rel = relative(ROOT, absolute).replaceAll('\\', '/');
  return rel.startsWith('../') ? file.replaceAll('\\', '/') : rel;
}

/** 本次暂存的代码文件：优先用 lint-staged 传进来的参数，没传再读暂存区。 */
function changedCodeFiles() {
  const passed = process.argv.slice(2).filter((arg) => !arg.startsWith('-'));
  const files = passed.length > 0 ? passed : stagedFiles();
  return [...new Set(files.map(repoRelative).filter((file) => CODE_FILE.test(file)))];
}

function main() {
  const files = changedCodeFiles();
  if (files.length === 0) {
    console.log('提交前单测：暂存的文件没有代码文件，跳过。');
    return;
  }
  console.log(`提交前单测：vitest related 只跑和 ${files.length} 个代码文件相关的单测。`);
  const result = spawnSync(
    'pnpm',
    [
      'exec',
      'vitest',
      'related',
      '--config',
      'config/vitest.config.ts',
      '--coverage=false',
      '--passWithNoTests',
      ...files,
      '--run',
    ],
    { cwd: ROOT, stdio: 'inherit', shell: process.platform === 'win32' },
  );
  if (result.status !== 0) {
    console.error(
      '提交前单测没过，提交已拦下（按上面的报错改；单跑一处：npx pnpm exec vitest related --config config/vitest.config.ts <文件> --run）',
    );
    process.exit(result.status ?? 1);
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) main();
