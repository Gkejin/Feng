import { AsyncLocalStorage } from 'node:async_hooks';
import { dirname, join } from 'node:path';
import { prepareWorktreeRemoval } from './deps-guard.mjs';
import { normalizePath, resolvePathForRepo } from './paths.mjs';

const UNDO_WINDOW_MS = 24 * 60 * 60 * 1000;
const EXEC_TIMEOUT_MS = 30_000;

/** 每条 git 命令都必须带的跨平台配置。 */
export const GIT_PREFIX = ['-c', 'core.longpaths=true', '-c', 'core.autocrlf=false'];

let gitDeps = null;

/**
 * 插件入口把基座的 resources.exec / ctx.fs 注入进来；没有受控接口就不跑 git。
 */
export function configureGitDeps(deps = {}) {
  const exec = deps.exec;
  const fs = deps.fs;
  if (exec === null || typeof exec?.run !== 'function') {
    throw new Error('git 模块缺少受控 exec.run 接口');
  }
  if (
    fs === null ||
    typeof fs?.mkdir !== 'function' ||
    typeof fs?.exists !== 'function' ||
    typeof fs?.remove !== 'function'
  ) {
    throw new Error('git 模块缺少受控文件接口');
  }
  gitDeps = { exec, fs, timer: deps.timer ?? null };
}

function requireGitDeps() {
  if (gitDeps === null) {
    throw new Error('git 模块尚未注入受控接口');
  }
  return gitDeps;
}

async function ensureDir(path) {
  await requireGitDeps().fs.mkdir(path, { recursive: true });
}

async function pathExists(path) {
  return await requireGitDeps().fs.exists(path);
}

async function removePath(path) {
  await requireGitDeps().fs.remove(path, { recursive: true, force: true });
}

export function formatCommand(args) {
  return `git ${args.map((arg) => JSON.stringify(arg)).join(' ')}`;
}

function stderrTail(value) {
  const lines = String(value ?? '')
    .split(/\r?\n/)
    .filter((line) => line.trim() !== '');
  return lines.slice(-20).join('\n');
}

function gitError(args, code, stderr, cause) {
  return new Error(
    `git 命令失败\n命令: ${formatCommand(args)}\n退出码: ${code}\nstderr（末 20 行）:\n${stderrTail(stderr) || '(空)'}`,
    cause === undefined ? undefined : { cause },
  );
}

/**
 * Windows 上同一仓库并发跑 git 会抢 .git/*.lock：packed-refs.lock / index.lock 被占时
 * git 直接以 1 退出（stderr 里是 could not delete reference / Another git process）。
 * 这类失败是瞬时的，等锁释放重跑即可，不属于真错误。
 */
const LOCK_CONTENTION_PATTERN =
  /could not delete reference|packed-refs\.lock|index\.lock|shallow\.lock|Another git process seems to be running|File exists/i;
/** 合并等锁：15 秒重试一次，最长 10 分钟；只等锁释放，绝不删锁。 */
const LOCK_RETRY_INTERVAL_MS = 15_000;
const LOCK_RETRY_MAX_MS = 10 * 60 * 1000;

/** 启动对账用：撞锁当场放弃、不等，留给下次启动或用户操作再试。 */
export const STARTUP_LOCK_RETRY = Object.freeze({ intervalMs: 0, maxMs: 0 });

/**
 * 一段异步流程里的 git 锁重试口径：只管 fn 里（含它 await 出去的）git 调用，
 * 同时在跑的用户操作不受影响，仍是默认的 15 秒一次、最多 10 分钟。
 */
const lockRetryScope = new AsyncLocalStorage();

function lockRetryNumber(value) {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null;
}

/** 在 fn 里跑的 runGit / runGitWithStatus 按 lockRetry 等锁；单次调用传的选项仍优先。 */
export function withGitLockRetry(lockRetry, fn) {
  const scoped = {
    intervalMs: lockRetryNumber(lockRetry?.intervalMs) ?? LOCK_RETRY_INTERVAL_MS,
    maxMs: lockRetryNumber(lockRetry?.maxMs) ?? LOCK_RETRY_MAX_MS,
  };
  return lockRetryScope.run(scoped, fn);
}

/** 走基座的 resources.timer（卸载时随插件释放）；没注入就不等，直接重试。 */
function delay(ms) {
  const timer = gitDeps?.timer;
  if (typeof timer?.setTimeout !== 'function') {
    return Promise.resolve();
  }
  return new Promise((resolveDelay) => {
    timer.setTimeout(resolveDelay, ms);
  });
}

function isLockContention(result) {
  if (result.code === 0 || result.timedOut === true) {
    return false;
  }
  return LOCK_CONTENTION_PATTERN.test(result.stderr);
}

/** 保留退出码，给 merge-tree 的 0/1/其他三种结果分别处理。 */
export async function runGitWithStatus(args, options = {}) {
  const { exec } = requireGitDeps();
  const fullArgs = [...GIT_PREFIX, ...args];
  const cwd = options.cwd === undefined ? undefined : (await resolvePathForRepo(options.cwd)).path;
  // 单次调用可传 lockRetryIntervalMs / lockRetryMaxMs；没传看 withGitLockRetry 圈的口径；
  // 都没有才按默认 15 秒一次、累计最多 10 分钟。
  const scoped = lockRetryScope.getStore();
  const retryIntervalMs =
    options.lockRetryIntervalMs ?? scoped?.intervalMs ?? LOCK_RETRY_INTERVAL_MS;
  const retryMaxMs = options.lockRetryMaxMs ?? scoped?.maxMs ?? LOCK_RETRY_MAX_MS;
  let waitedMs = 0;
  let result;
  for (;;) {
    result = await exec.run('git', fullArgs, {
      ...(cwd === undefined ? {} : { cwd }),
      timeoutMs: options.timeoutMs ?? EXEC_TIMEOUT_MS,
    });
    if (!isLockContention(result) || waitedMs >= retryMaxMs) {
      break;
    }
    const wait = Math.min(retryIntervalMs, retryMaxMs - waitedMs);
    if (wait <= 0) {
      break;
    }
    await delay(wait);
    waitedMs += wait;
  }
  const stderr = result.stderr ?? '';
  if (result.timedOut === true) {
    return { code: 'unknown', stdout: result.stdout ?? '', stderr: `${stderr}\n命令超时` };
  }
  return {
    code: result.code === null ? 'unknown' : result.code,
    stdout: result.stdout ?? '',
    stderr,
  };
}

/** 不经过 shell，直接调用系统 git；失败时带命令参数、退出码和 stderr 末 20 行。 */
export async function runGit(args, options = {}) {
  const fullArgs = [...GIT_PREFIX, ...args];
  const result = await runGitWithStatus(args, options);
  if (result.code !== 0) {
    throw gitError(fullArgs, result.code, result.stderr);
  }
  return result.stdout;
}

export async function gitHead(repoPath) {
  return (await runGit(['rev-parse', 'HEAD'], { cwd: repoPath })).trim();
}

export async function currentBranch(repoPath) {
  return (await runGit(['symbolic-ref', '--short', 'HEAD'], { cwd: repoPath })).trim();
}

export async function listBranches(repoPath) {
  const output = await runGit(['for-each-ref', '--format=%(refname:short)', 'refs/heads/'], {
    cwd: repoPath,
  });
  return output
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line !== '');
}

/** porcelain 里原因带换行等特殊字符时 git 会加 C 风格引号；去掉引号、还原常见转义。 */
function unquoteGitReason(text) {
  if (text.length < 2 || !text.startsWith('"') || !text.endsWith('"')) {
    return text;
  }
  return text
    .slice(1, -1)
    .replace(/\\(["\\nt])/g, (_, char) => (char === 'n' ? '\n' : char === 't' ? '\t' : char));
}

export function parseWorktreeList(output) {
  const blocks = output.split(/\r?\n\r?\n/);
  const result = [];
  for (const block of blocks) {
    let path = '';
    let head = '';
    let branch = '';
    let prunable = false;
    let locked = false;
    let lockReason = '';
    for (const line of block.split(/\r?\n/)) {
      if (line.startsWith('worktree ')) {
        path = line.slice('worktree '.length).trim();
      } else if (line.startsWith('HEAD ')) {
        head = line.slice('HEAD '.length).trim();
      } else if (line.startsWith('branch ')) {
        branch = line.slice('branch refs/heads/'.length);
      } else if (line.startsWith('prunable ')) {
        prunable = true;
      } else if (line === 'locked' || line.startsWith('locked ')) {
        // “locked” 或 “locked <原因>”（如 initializing）：锁着的工作树 git worktree remove 会直接拒。
        locked = true;
        lockReason = unquoteGitReason(line.slice('locked'.length).trim());
      }
    }
    if (path !== '') {
      result.push({ path, head, branch, prunable, locked, lockReason });
    }
  }
  return result;
}

export async function listWorktrees(repoPath) {
  return parseWorktreeList(await runGit(['worktree', 'list', '--porcelain'], { cwd: repoPath }));
}

/**
 * 新检出一份要写几千个文件，机器忙时普通 git 命令的 30 秒不够：到点被掐断会留下只有一半文件、
 * 还锁着的副本，后面的派活就卡在它上面。给足时间；真没建成就把半截的目录和分支一起收掉。
 */
export const ADD_WORKTREE_TIMEOUT_MS = 150_000;

export async function addWorktree(options) {
  const worktreePath = (await resolvePathForRepo(options.worktreePath)).path;
  await ensureDir(dirname(options.worktreePath));
  try {
    await runGit(['worktree', 'add', '-b', options.branch, worktreePath, options.baseRef], {
      cwd: options.repoPath,
      timeoutMs: ADD_WORKTREE_TIMEOUT_MS,
    });
  } catch (error) {
    const left = await listWorktrees(options.repoPath).catch(() => []);
    // 只收这次自己建的那份：按分支名认，同名目录早就在的不碰。
    if (left.some((item) => item.branch === options.branch)) {
      await runGitWithStatus(['worktree', 'remove', '--force', '--force', worktreePath], {
        cwd: options.repoPath,
      }).catch(() => undefined);
      await runGitWithStatus(['branch', '-D', options.branch], { cwd: options.repoPath }).catch(
        () => undefined,
      );
    }
    throw error;
  }
  // 建好后再解一次：新 worktree 已是 git 工作树，能把短路径映射成长路径。
  await resolvePathForRepo(options.worktreePath);
}

/** 仓库里登记了 package.json 的各个目录（根目录记成 ''），即各包 node_modules 所在处。 */
export async function workspaceDirectories(repoPath) {
  const manifests = await runGit(
    ['ls-files', '-z', '--', 'package.json', ':(glob)**/package.json'],
    { cwd: repoPath },
  );
  const directories = new Set(['']);
  for (const manifest of manifests.split('\0').filter(Boolean)) {
    if (manifest.includes('/node_modules/')) continue;
    const slash = manifest.lastIndexOf('/');
    directories.add(slash === -1 ? '' : manifest.slice(0, slash));
  }
  return [...directories];
}

/** 把主仓库各包已装的依赖链进工作副本，避免每次派活离线安装一遍。 */
export async function linkWorktreeDependencies(options) {
  const directories = await workspaceDirectories(options.repoPath);
  const linked = [];
  for (const directory of directories) {
    const source = join(options.repoPath, directory, 'node_modules');
    if (!(await options.fs.exists(source))) continue;
    const target = join(options.worktreePath, directory, 'node_modules');
    await options.fs.linkDirectory(target, source);
    linked.push(directory === '' ? '.' : directory);
  }
  return linked;
}

const REMOVE_DIR_RETRY_DELAYS_MS = [80, 200, 400];

/**
 * git worktree remove --force 在 Windows 上会把目录留在原地（文件句柄未释放、杀软/索引
 * 服务正扫），这时只能自己删；删不掉就等一小会儿再删一次，别把“没删干净”当成功。
 */
async function removeDirectoryWithRetry(path) {
  for (let attempt = 0; ; attempt += 1) {
    if (!(await pathExists(path))) {
      return;
    }
    try {
      await removePath(path);
    } catch (error) {
      if (attempt >= REMOVE_DIR_RETRY_DELAYS_MS.length) {
        throw error;
      }
      await delay(
        REMOVE_DIR_RETRY_DELAYS_MS[Math.min(attempt, REMOVE_DIR_RETRY_DELAYS_MS.length - 1)],
      );
      continue;
    }
    if (!(await pathExists(path))) {
      return;
    }
    if (attempt >= REMOVE_DIR_RETRY_DELAYS_MS.length) {
      throw new Error(`目录删不掉：${path}`);
    }
    await delay(
      REMOVE_DIR_RETRY_DELAYS_MS[Math.min(attempt, REMOVE_DIR_RETRY_DELAYS_MS.length - 1)],
    );
  }
}

/** 目录/登记本来就不在了不算失败：这种“不用删”的报错不能混进 errors。 */
const ALREADY_GONE_PATTERN =
  /is not a working tree|not a git repository|No such file or directory|系统找不到指定的路径|fatal: '.*' is not a working tree/i;

function isAlreadyGone(error) {
  return ALREADY_GONE_PATTERN.test(error instanceof Error ? error.message : String(error));
}

/** 查不到登记（仓库不可用）就返回 null：调用方照老办法试一次 remove，报错仍进 errors。 */
async function listWorktreesOrNull(repoPath) {
  try {
    return await listWorktrees(repoPath);
  } catch {
    return null;
  }
}

export async function removeWorktree(options) {
  const errors = [];
  const step = async (name, action) => {
    try {
      await action();
    } catch (error) {
      if (isAlreadyGone(error)) {
        return;
      }
      errors.push({ step: name, message: error instanceof Error ? error.message : String(error) });
    }
  };
  const worktreePath = (await resolvePathForRepo(options.worktreePath)).path;

  // 删之前先护住主仓依赖：主仓里被改指向副本的依赖链接改回来，再只拆副本里的链接本身；
  // 主仓还有改不回来的就整份不删，免得删完主仓编译断掉。没给 guardFs 的老调用照旧直接删。
  let repaired = [];
  if (options.guardFs !== undefined && options.guardFs !== null) {
    let directories = [''];
    try {
      directories = await workspaceDirectories(options.repoPath);
    } catch {
      // 仓库读不出包清单时至少查根目录的 node_modules。
    }
    const guard = await prepareWorktreeRemoval({
      fs: options.guardFs,
      repoPath: options.repoPath,
      worktreePath: options.fsPath ?? options.worktreePath,
      directories,
    });
    repaired = guard.repaired;
    if (guard.blocked) {
      return {
        errors: guard.errors.map((message) => ({ step: '保护原项目依赖', message })),
        repaired,
      };
    }
  }

  // 先看 git 自己的登记：锁着的（如 initializing 没跑完）工作树 git worktree remove 直接拒，
  // 没登记的目录（登记被 prune 掉、目录是手工拷来的）报 “is not a working tree”，两种都得换走法。
  const listed = await listWorktreesOrNull(options.repoPath);
  const entry =
    listed === null
      ? null
      : listed.find(
          (item) =>
            sameGitPath(item.path, worktreePath) || sameGitPath(item.path, options.worktreePath),
        );
  const unregistered = listed !== null && entry === undefined;

  if (!unregistered) {
    let unlockError = null;
    if (entry?.locked === true) {
      try {
        await runGit(['worktree', 'unlock', entry.path], { cwd: options.repoPath });
      } catch (error) {
        unlockError = error;
      }
    }
    const errorsBeforeRemove = errors.length;
    await step('git worktree remove', async () => {
      await runGit(['worktree', 'remove', '--force', worktreePath], {
        cwd: options.repoPath,
      });
    });
    // 解锁失败本身不算删不掉：remove 也失败时把解锁的报错一并留下，方便查为什么删不掉。
    if (unlockError !== null && errors.length > errorsBeforeRemove) {
      errors.push({
        step: 'git worktree unlock',
        message: unlockError instanceof Error ? unlockError.message : String(unlockError),
      });
    }
  }

  // 文件接口按基座授权作用域内的路径走：git 解出来的长路径和基座授的短路径（8.3）字面不同，
  // 拿长路径核 scope 会被判越界，兜底删除就永远落空；服务端删副本时把作用域内路径传进来。
  try {
    await removeDirectoryWithRetry(options.fsPath ?? options.worktreePath);
  } catch (error) {
    errors.push({
      step: '删除目录',
      message: error instanceof Error ? error.message : String(error),
    });
  }

  // 先把已消失的工作树登记清掉，再删分支：分支还挂在登记上时 branch -D 会被 git 拒。
  await step('git worktree prune', async () => {
    await runGit(['worktree', 'prune'], { cwd: options.repoPath });
  });

  if (options.branch.startsWith('pa/')) {
    await step('git branch -D', async () => {
      await runGit(['branch', '-D', options.branch], { cwd: options.repoPath });
    });
    // 以“分支真没了”为准收口，别只信某一步的退出码。
    if (!errors.some((error) => error.step === 'git branch -D')) {
      try {
        const branches = await listBranches(options.repoPath);
        if (branches.includes(options.branch)) {
          errors.push({ step: 'git branch -D', message: `分支仍在：${options.branch}` });
        }
      } catch (error) {
        errors.push({
          step: '核对分支',
          message: error instanceof Error ? error.message : String(error),
        });
      }
    }
  }

  return { errors, repaired };
}

/**
 * 合并前预演：0 干净，1 冲突，其他退出码按出错处理。
 * --name-only 下，冲突文件在第一行 tree 之后、第一个空行之前。
 */
export async function previewMerge(repoPath, targetBranch, worktreeBranch, options = {}) {
  const args = ['merge-tree', '--write-tree', '--name-only', targetBranch, worktreeBranch];
  const fullArgs = [...GIT_PREFIX, ...args];
  const result = await runGitWithStatus(args, { cwd: repoPath, ...options });
  const lines = result.stdout.split(/\r?\n/).map((line) => line.trim());
  const tree = lines[0] ?? '';
  if (result.code === 0) {
    return { clean: true, tree, conflicts: [] };
  }
  if (result.code === 1) {
    const conflicts = [];
    for (const line of lines.slice(1)) {
      if (line === '') {
        break;
      }
      conflicts.push(line);
    }
    return { clean: false, tree, conflicts };
  }
  throw gitError(fullArgs, result.code, result.stderr);
}

/** 并回预演撞冲突时，把目标分支的最新提交合进这份工作副本（合到副本当前分支）。
 * 退出码 1 是预期里的冲突：冲突标记正好留给原成员去解，返回 { merged: false, conflicts: true }；
 * 其他退出码（副本里已有没结的合并等）才抛错，由调用方把原因带回去。只在副本里跑，不碰主仓。
 */
export async function mergeTargetIntoWorktree(worktreePath, targetBranch) {
  const args = ['merge', '-m', `并回对齐 ${targetBranch}`, targetBranch];
  const result = await runGitWithStatus(args, { cwd: worktreePath });
  if (result.code === 1) {
    return { merged: false, conflicts: true };
  }
  if (result.code !== 0) {
    throw gitError([...GIT_PREFIX, ...args], result.code, result.stderr);
  }
  return { merged: true, conflicts: false };
}

/** 主仓库工作区未提交文件； porcelain 的每一行就是一个条目。给了 paths 就只查这些路径。 */
export async function workingTreeChanges(repoPath, paths = null) {
  const args = ['status', '--porcelain'];
  if (Array.isArray(paths) && paths.length > 0) {
    args.push('--', ...paths);
  }
  const output = await runGit(args, { cwd: repoPath });
  return output
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line !== '');
}

/** 这次并回会动到的文件：主线...分支 三点差，正好是分支相对主线改过的路径。 */
export async function filesChangedInBranch(repoPath, targetBranch, branch) {
  const output = await runGit(['diff', '--name-only', `${targetBranch}...${branch}`], {
    cwd: repoPath,
  });
  return output
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line !== '');
}

/**
 * 会挡住这次并回的未提交改动：只看主线...分支列出的那几个文件在主仓里脏没脏。
 * 主仓别处常年有别的活留下的改动（docs/代码结构/ 等），按整个仓库判就一件都合不进去。
 */
export async function mergeBlockingChanges(repoPath, targetBranch, branch) {
  const files = await filesChangedInBranch(repoPath, targetBranch, branch);
  if (files.length === 0) {
    return [];
  }
  return workingTreeChanges(repoPath, files);
}

/**
 * 分支里有没有主线之外的提交：git rev-list 主线..分支 有输出就算有。
 * 命令失败按“有”算（保守不清），调用方据此保留旧副本并提醒。
 */
export async function branchExtraCommits(repoPath, mainBranch, branch) {
  const result = await runGitWithStatus(['rev-list', `${mainBranch}..${branch}`], {
    cwd: repoPath,
  });
  if (result.code !== 0) {
    return true;
  }
  return result.stdout.trim() !== '';
}

/** 改动对比：文件清单和逐文件增删行数，交主脑看，不改工作区。 */
export async function diffChanges(repoPath, targetBranch, worktreeBranch) {
  const range = `${targetBranch}...${worktreeBranch}`;
  const [stat, names] = await Promise.all([
    runGit(['diff', '--stat', range], { cwd: repoPath }),
    runGit(['diff', '--name-only', range], { cwd: repoPath }),
  ]);
  const files = names
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line !== '');
  return { stat: stat.trimEnd(), files };
}

/** 真合并：只在不脏且预演干净时调用，不替用户提交或暂存。 */
export async function mergeWorktree(options) {
  const { repoPath, targetBranch, branch, taskId } = options;
  const activeBranch = await currentBranch(repoPath);
  if (activeBranch !== targetBranch) {
    throw new Error(
      `主仓库当前分支是 ${activeBranch}，不是原项目要并回的分支 ${targetBranch}，这次不并回`,
    );
  }
  const blocking = await mergeBlockingChanges(repoPath, targetBranch, branch);
  if (blocking.length > 0) {
    const firstTen = blocking
      .slice(0, 10)
      .map((line) => `  ${line}`)
      .join('\n');
    throw new Error(
      `原项目里要并回的文件还有没存进版本记录的改动，这次不并回；这些文件（前 10 个）：\n${firstTen}`,
    );
  }
  const preMergeHead = await gitHead(repoPath);
  try {
    await runGit(['merge', '--no-ff', '-m', `合并 ${taskId}`, branch], { cwd: repoPath });
  } catch (mergeError) {
    // 半合并会让主仓停在 MERGE_HEAD 和冲突标记里，先看合并真开了没，开了先收场再报原错。
    const mergeStarted = await runGitWithStatus(['rev-parse', '-q', '--verify', 'MERGE_HEAD'], {
      cwd: repoPath,
    })
      .then((result) => result.code === 0)
      .catch(() => false);
    if (mergeStarted) {
      let abortSucceeded = true;
      let abortReason = '';
      try {
        await runGit(['merge', '--abort'], { cwd: repoPath });
      } catch (abortError) {
        abortSucceeded = false;
        const abortMessage = abortError instanceof Error ? abortError.message : String(abortError);
        abortReason = abortMessage.split(/\r?\n/, 1)[0];
      }
      // 收场失败也要报出来，但不盖住并回失败本身（原错放在前面）。
      const mergeMessage = mergeError instanceof Error ? mergeError.message : String(mergeError);
      const outcome = abortSucceeded
        ? '已中止合并'
        : `中止合并也没成功，主仓可能还停在半合并：${abortReason}`;
      throw new Error(`${mergeMessage}\n${outcome}`, { cause: mergeError });
    }
    throw mergeError;
  }
  const mergedCommit = await gitHead(repoPath);
  return { preMergeHead, mergedCommit };
}

/** 撤销：24 小时窗口内且目标分支没有新提交，才 reset --keep 回合并前。 */
export async function undoMerge(options) {
  const {
    repoPath,
    targetBranch,
    preMergeHead,
    mergedCommit,
    mergedAt,
    now = Date.now(),
  } = options;
  if (
    typeof mergedAt !== 'number' ||
    !Number.isFinite(mergedAt) ||
    now < mergedAt ||
    now - mergedAt > UNDO_WINDOW_MS
  ) {
    throw new Error('已过并回后 24 小时的撤回期限');
  }
  if (typeof preMergeHead !== 'string' || preMergeHead === '') {
    throw new Error('缺少并回前的版本记录，拒绝撤销');
  }
  const activeBranch = await currentBranch(repoPath);
  if (activeBranch !== targetBranch) {
    throw new Error(
      `主仓库当前分支是 ${activeBranch}，不是原项目要并回的分支 ${targetBranch}，拒绝撤销`,
    );
  }
  const head = await gitHead(repoPath);
  if (typeof mergedCommit !== 'string' || mergedCommit === '' || head !== mergedCommit) {
    throw new Error('原项目在并回后已有新的版本记录，拒绝撤销');
  }
  await runGit(['reset', '--keep', preMergeHead], { cwd: repoPath });
  return { head: await gitHead(repoPath) };
}

/**
 * 把工作副本当前内容写成一棵 git tree：暂存区、已修改和未跟踪文件都收，忽略文件不收。
 * 先记下原索引再 add -A，写完 finally 读回原索引；检查点不偷改成员本来准备提交的暂存状态。
 */
export async function snapshotWorktree(worktreePath) {
  const indexTree = (await runGit(['write-tree'], { cwd: worktreePath })).trim();
  try {
    await runGit(['add', '-A'], { cwd: worktreePath });
    return (await runGit(['write-tree'], { cwd: worktreePath })).trim();
  } finally {
    await runGit(['read-tree', indexTree], { cwd: worktreePath });
  }
}

/** 两棵工作副本快照的差异文件；-z 避免空格和中文路径被截断。 */
export async function diffWorktreeTrees(worktreePath, leftTree, rightTree) {
  const output = await runGit(['diff', '--name-only', '-z', leftTree, rightTree], {
    cwd: worktreePath,
  });
  return output
    .split('\0')
    .map((path) => path.trim())
    .filter((path) => path !== '')
    .sort();
}

/**
 * 回到检查点：工作区换成检查点那棵树，之后新建、没被忽略的文件删掉，被忽略的不动；
 * 最后把暂存区退回 HEAD，免得检查点里原本没跟踪的文件变成「已暂存」。
 */
export async function restoreWorktreeCheckpoint(worktreePath, tree) {
  await runGit(['read-tree', '--reset', '-u', tree], { cwd: worktreePath });
  await runGit(['clean', '-fd'], { cwd: worktreePath });
  await runGit(['reset', '-q'], { cwd: worktreePath });
}

export async function worktreeHasConflicts(worktreePath) {
  const output = await runGit(['ls-files', '-u'], { cwd: worktreePath });
  return output.trim() !== '';
}

export async function gitTreeExists(worktreePath, tree) {
  const result = await runGitWithStatus(['cat-file', '-e', `${tree}^{tree}`], {
    cwd: worktreePath,
  });
  return result.code === 0;
}

export function sameGitPath(left, right) {
  return normalizePath(left) === normalizePath(right);
}
