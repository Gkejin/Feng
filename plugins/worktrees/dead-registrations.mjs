/**
 * 启动对账清「initializing」锁死的旧登记：`git worktree add` 半路被杀，目录没了，
 * 源仓库 `.git/worktrees/<名>/locked` 还写着 initializing，`git worktree prune` 会跳过锁着的，
 * `git worktree list` 就一直堆着死登记。只动三条都满足的：指向本插件的工作副本数据目录、
 * 目录已经不在、锁定原因正是 initializing；先 unlock 再 prune。目录还在或别的原因锁着的一律不动。
 */
import process from 'node:process';
import { join, relative } from 'node:path';
import { isInsideDirectory } from './deps-guard.mjs';
import { listWorktrees, runGit } from './git.mjs';

/** git 写这把锁时用的原因；只认这一个，用户自己 `git worktree lock` 的都留着。 */
export const INITIALIZING_LOCK_REASON = 'initializing';

function messageOf(error) {
  return error instanceof Error ? error.message : String(error);
}

/**
 * repoPaths：要查的源仓库；roots：工作副本数据目录的几种写法（作用域内路径、真实路径），
 * 第一个是作用域内路径，判目录在不在时用它拼；exists 查不出来（抛错）按「还在」算，宁可不动。
 */
export async function pruneDeadInitializingWorktrees(options) {
  const caseInsensitive = options.caseInsensitive ?? process.platform === 'win32';
  const roots = (options.roots ?? []).filter((root) => typeof root === 'string' && root !== '');
  const cleaned = [];
  const errors = [];
  if (roots.length === 0) {
    return { cleaned, errors };
  }
  const scopedRoot = roots[0];
  const seen = new Set();
  for (const repoPath of options.repoPaths ?? []) {
    const repoKey = caseInsensitive ? String(repoPath).toLowerCase() : String(repoPath);
    if (repoPath === '' || seen.has(repoKey)) {
      continue;
    }
    seen.add(repoKey);
    let entries;
    try {
      entries = await listWorktrees(repoPath);
    } catch {
      // 源仓库不在了或不是仓库：没有登记可清，也不每次启动都报一遍。
      continue;
    }
    const dead = [];
    for (const entry of entries) {
      if (entry.locked !== true || entry.lockReason !== INITIALIZING_LOCK_REASON) {
        continue;
      }
      const root = roots.find((item) => isInsideDirectory(item, entry.path, caseInsensitive));
      if (root === undefined) {
        continue;
      }
      const rel = relative(root, entry.path);
      if (rel === '') {
        continue;
      }
      let present;
      try {
        present = await options.exists(join(scopedRoot, rel));
      } catch {
        present = true;
      }
      if (present) {
        continue;
      }
      dead.push(entry);
    }
    if (dead.length === 0) {
      continue;
    }
    const unlocked = [];
    for (const entry of dead) {
      try {
        await runGit(['worktree', 'unlock', entry.path], { cwd: repoPath });
        unlocked.push(entry);
      } catch (error) {
        errors.push(`源仓库（${repoPath}）解不开死登记 ${entry.path} 的锁：${messageOf(error)}`);
      }
    }
    if (unlocked.length === 0) {
      continue;
    }
    try {
      await runGit(['worktree', 'prune'], { cwd: repoPath });
    } catch (error) {
      errors.push(`源仓库（${repoPath}）清死登记失败：${messageOf(error)}`);
      continue;
    }
    for (const entry of unlocked) {
      cleaned.push({ repoPath, path: entry.path });
    }
  }
  return { cleaned, errors };
}

/** 对账日志那一行：清了几条、在哪几个源仓库。 */
export function formatDeadRegistrationNotice(cleaned) {
  if (cleaned.length === 0) {
    return '';
  }
  const repos = [...new Set(cleaned.map((item) => item.repoPath))];
  return `已清掉 ${cleaned.length} 条建副本半路中断留下的死登记（源仓库：${repos.join('、')}）`;
}
