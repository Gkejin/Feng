/**
 * 出包目录：把要出的提交挂成主仓同级的一棵 detach 工作树，在里面单独装依赖。
 * 主仓里别的会话改到一半、没提交的代码不进包；出包期间主仓随便提交也不影响这棵树。
 * 不能把 node_modules 联回主仓：pnpm 会按副本的锁文件修剪主仓依赖，工作区包（@feng/*）的链接也会指回主仓源码。
 * 建、切、坏了自己重建由这里负责；git 调用和装依赖的命令由调用方注入，便于临时仓库里跑单测。
 */
import { existsSync, lstatSync, mkdirSync, realpathSync, rmSync, unlinkSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';

/** 出包目录固定在仓库根的同级，名字短；不写死绝对路径。 */
export function buildDirOf(root) {
  return join(dirname(resolve(root)), 'Feng-build');
}

/** 端到端副本目录：和出包目录同级、另起一个名字，互不干扰。 */
export function e2eDirOf(root) {
  return join(dirname(resolve(root)), 'Feng-e2e');
}

/** 版本文件的两项：commit 是实际出包的提交（12 位），dirty 只按出包目录的工作区算。 */
export function versionInfoOf(head, status) {
  return { commit: String(head ?? '').slice(0, 12), dirty: String(status ?? '') !== '' };
}

function nodeModulesIsLink(dir) {
  const path = join(dir, 'node_modules');
  if (!existsSync(path)) return false;
  return lstatSync(path).isSymbolicLink();
}

function removeDir(dir) {
  rmSync(dir, { recursive: true, force: true, maxRetries: 6, retryDelay: 200 });
}

/** 只摘掉顶层的联接，不顺着它删主仓的东西。 */
function removeNodeModulesLink(dir) {
  const path = join(dir, 'node_modules');
  try {
    if (lstatSync(path).isSymbolicLink()) unlinkSync(path);
  } catch (error) {
    if (error?.code !== 'ENOENT') throw error;
  }
}

function headOf(deps, dir) {
  try {
    return deps.git(['rev-parse', 'HEAD'], dir);
  } catch {
    return '';
  }
}

function samePath(a, b) {
  try {
    return realpathSync.native(a) === realpathSync.native(b);
  } catch {
    return resolve(a) === resolve(b);
  }
}

function registered(deps, dir) {
  try {
    return samePath(deps.git(['rev-parse', '--show-toplevel'], dir), dir);
  } catch {
    return false;
  }
}

function addWorktree(deps, root, dir, commit) {
  mkdirSync(dirname(dir), { recursive: true });
  deps.git(['worktree', 'add', '--detach', dir, commit], root);
}

function recreate(deps, root, dir, commit) {
  deps.log?.(`出包目录坏了，删掉重建：${dir}`);
  if (existsSync(dir)) removeDir(dir);
  try {
    deps.git(['worktree', 'prune'], root);
  } catch {
    // 工作树登记本来就没了：prune 报错也照建。
  }
  addWorktree(deps, root, dir, commit);
}

/**
 * 建或切到要出的提交，并在出包目录里装依赖。
 * deps.git(args, cwd) 成功返回 stdout 字符串、失败抛异常；deps.install(dir) 装依赖、失败抛异常。
 * 返回实际提交、目录、是不是新建/切换/重装过、以及各步耗时（毫秒）。
 */
export async function ensureBuildDir({ root, commit = '', dir, deps } = {}) {
  if (!deps?.git || !deps?.install) throw new Error('ensureBuildDir 要注入 git 和 install');
  const target = resolve(dir ?? buildDirOf(root));
  const started = deps.now?.() ?? Date.now();
  const wanted = deps.git(['rev-parse', `${commit || 'HEAD'}^{commit}`], root);
  let created = false;
  let switched = false;
  let reinstalled = false;

  if (!existsSync(target) || !registered(deps, target)) {
    if (existsSync(target)) recreate(deps, root, target, wanted);
    else addWorktree(deps, root, target, wanted);
    created = true;
  } else {
    const current = headOf(deps, target);
    if (current !== wanted) {
      // 副本里跑账本会改 docs/测试状态/账本.json，切提交前只还原副本自己写的这笔，别把整座副本删掉重装。
      deps.restore?.(target);
      const since = deps.now?.() ?? Date.now();
      try {
        deps.git(['checkout', '--detach', wanted], target);
        deps.restoreAfter?.(target);
        switched = true;
      } catch {
        recreate(deps, root, target, wanted);
        created = true;
      }
      deps.log?.(
        `出包目录切到 ${wanted.slice(0, 12)}，用时 ${(deps.now?.() ?? Date.now()) - since} 毫秒`,
      );
    }
  }
  if (headOf(deps, target) !== wanted) recreate(deps, root, target, wanted);

  const installOnce = () => {
    removeNodeModulesLink(target);
    deps.install(target);
    if (nodeModulesIsLink(target)) {
      throw new Error(`出包目录的 node_modules 是指向别处的联接：${target}`);
    }
  };
  const installSince = deps.now?.() ?? Date.now();
  deps.log?.(`出包目录装依赖：${target}`);
  try {
    installOnce();
  } catch (error) {
    deps.log?.(
      `装依赖失败，删掉重建再来一次：${error instanceof Error ? error.message : String(error)}`,
    );
    recreate(deps, root, target, wanted);
    installOnce();
    reinstalled = true;
  }
  deps.log?.(`出包目录装好依赖，用时 ${(deps.now?.() ?? Date.now()) - installSince} 毫秒`);
  return {
    dir: target,
    commit: wanted,
    created,
    switched,
    reinstalled,
    elapsedMs: (deps.now?.() ?? Date.now()) - started,
  };
}
