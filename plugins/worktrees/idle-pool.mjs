/**
 * 空闲工作副本：做完的活（并回后过了撤回期）的工作副本不删，洗干净留着给同一个仓库的下一件活接着用，
 * 省掉每次重新检出整个仓库（用户要求省硬盘、省时间）。留着的有上限，超了收最旧的。
 *
 * 放在插件数据目录的「工作副本-空闲」下，不放「工作副本」里：那里没登记的目录启动对账会当孤儿删。
 * 目录名以收进来的时间打头，按名字排就是从旧到新。留着的副本在源仓库里仍是 git 登记的工作树，
 * 停在分离头指针上、没有自己的分支；拿去用时 `git worktree move` 挪回「工作副本」下新任务的目录，
 * 再从起点提交建这件的分支。只留依赖目录（node_modules，复用省时间就省在这里）；上一件被忽略的构建产物、
 * 测试结果（dist、.cache 这类）一律清掉，不让新任务的验收拿旧产物虚过或虚挂。
 */
import { join } from 'node:path';
import { sameGitPath } from './git.mjs';

/** 清副本时留下的：只有依赖目录。别的没跟踪、被忽略的一律清掉（git clean -x 只认 -e 给的规则）。 */
const CLEAN_KEEPING_DEPS = ['clean', '-fdx', '-e', 'node_modules'];

/** 插件数据目录下放空闲副本的目录名。 */
export const IDLE_DIRECTORY = '工作副本-空闲';
/** 最多留几份空闲副本（所有仓库合计）：超了收最旧的。 */
export const IDLE_CAP = 3;

let sequence = 0;

/** 新收进来的空闲副本的目录名：时间打头，同一毫秒收多份时靠序号分开。 */
export function idleName(now = Date.now()) {
  sequence = (sequence + 1) % 1000;
  return `${String(now).padStart(15, '0')}-${String(sequence).padStart(3, '0')}`;
}

/** 目录名从旧到新排；不是本模块起的名字（时间打头）不认，原样不碰。 */
export function sortIdleNames(names) {
  return names.filter((name) => /^\d{15}-\d{3}$/.test(name)).sort();
}

/** 超了上限要收掉的那几份（最旧的在前）。 */
export function overCap(names, cap = IDLE_CAP) {
  const sorted = sortIdleNames(names);
  return sorted.length > cap ? sorted.slice(0, sorted.length - cap) : [];
}

/**
 * 把并回过、撤回期也过了的副本收成空闲：扔掉没提交的东西和被忽略的产物（只留依赖目录），
 * 切到分离头指针，挪进空闲目录。原来的 pa/ 分支由调用方挪完后删（已并回，删了不丢东西）。
 * 挪之前哪一步失败就抛，调用方照老办法整份删掉。
 * idleRoot 要已经建好（git 挪目录不建上层）。deps.runGit(args, { cwd })。
 */
export async function parkWorktree({ row, idleRoot, runGit, now = Date.now() }) {
  const target = join(idleRoot, idleName(now));
  await runGit(['reset', '--hard'], { cwd: row.worktreePath });
  await runGit(CLEAN_KEEPING_DEPS, { cwd: row.worktreePath });
  await runGit(['checkout', '--detach'], { cwd: row.worktreePath });
  await runGit(['worktree', 'move', row.worktreePath, target], { cwd: row.repoPath });
  return target;
}

/**
 * 给新任务找一份同仓库的空闲副本挪过去用：从新到旧试，挪成了就在那里从起点提交建这件的分支。
 * 找不到同仓库的或都挪不动给 null，调用方照老办法新建。挪过去之后建分支失败就抛（带上已挪到的位置），
 * 调用方把那个目录按删副本处理掉再新建。
 * deps：list(idleRoot) 列目录名、sourceRepoOf(dir) 读它属于哪个源仓库、runGit(args, { cwd })。
 */
export async function takeIdleWorktree({
  repoPath,
  worktreePath,
  branch,
  baseRef,
  idleRoot,
  list,
  sourceRepoOf,
  runGit,
}) {
  let names;
  try {
    names = sortIdleNames(await list(idleRoot)).reverse();
  } catch {
    return null;
  }
  for (const name of names) {
    const directory = join(idleRoot, name);
    const source = await sourceRepoOf(directory);
    if (source === null || !sameGitPath(source, repoPath)) continue;
    try {
      await runGit(['worktree', 'move', directory, worktreePath], { cwd: repoPath });
    } catch {
      continue;
    }
    try {
      // 空闲期间可能被人动过：-f 丢掉跟踪文件上的改动，clean 去掉多出来的文件和产物（留依赖），
      // 再确认一遍是干净的，不让新任务接着用别人留下的半成品。
      await runGit(['checkout', '-f', '-b', branch, baseRef], { cwd: worktreePath });
      await runGit(CLEAN_KEEPING_DEPS, { cwd: worktreePath });
      const left = String((await runGit(['status', '--porcelain'], { cwd: worktreePath })) ?? '');
      if (left.trim() !== '') throw new Error(`洗完还不干净：${left.trim().slice(0, 200)}`);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      throw Object.assign(new Error(`空闲副本挪过来了但建分支失败：${message}`), {
        movedTo: worktreePath,
      });
    }
    return { reusedFrom: directory };
  }
  return null;
}
