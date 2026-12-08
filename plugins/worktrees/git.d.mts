export interface GitWorktree {
  readonly path: string;
  readonly head: string;
  readonly branch: string;
  readonly prunable: boolean;
}

export interface MergePreview {
  readonly clean: boolean;
  readonly tree: string;
  readonly conflicts: readonly string[];
}

export interface DiffChanges {
  readonly stat: string;
  readonly files: readonly string[];
}

export const GIT_PREFIX: readonly string[];
export function configureGitDeps(deps?: {
  readonly exec?: {
    run(
      command: string,
      args: readonly string[],
      options?: { readonly cwd?: string },
    ): Promise<{
      readonly code: number | null;
      readonly stdout: string;
      readonly stderr: string;
      readonly timedOut: boolean;
    }>;
  } | null;
  readonly fs?: {
    mkdir(path: string): Promise<void>;
    exists(path: string): Promise<boolean>;
    remove(path: string, options?: unknown): Promise<void>;
  } | null;
  readonly timer?: {
    setTimeout(callback: () => void, ms: number): unknown;
    setInterval(callback: () => void, ms: number): { dispose(): void };
  };
}): void;
export function formatCommand(args: readonly string[]): string;
export function runGitWithStatus(
  args: readonly string[],
  options?: {
    readonly cwd?: string;
    readonly timeoutMs?: number;
    readonly lockRetryIntervalMs?: number;
    readonly lockRetryMaxMs?: number;
  },
): Promise<{ readonly code: number | string; readonly stdout: string; readonly stderr: string }>;
export function runGit(
  args: readonly string[],
  options?: { readonly cwd?: string },
): Promise<string>;
export function gitHead(repoPath: string): Promise<string>;
export function currentBranch(repoPath: string): Promise<string>;
export function listBranches(repoPath: string): Promise<readonly string[]>;
export function parseWorktreeList(output: string): readonly GitWorktree[];
export function listWorktrees(repoPath: string): Promise<readonly GitWorktree[]>;
export function addWorktree(options: {
  readonly repoPath: string;
  readonly worktreePath: string;
  readonly branch: string;
  readonly baseRef: string;
}): Promise<void>;
export function linkWorktreeDependencies(options: {
  readonly repoPath: string;
  readonly worktreePath: string;
  readonly fs: {
    exists(path: string): Promise<boolean>;
    linkDirectory(path: string, target: string): Promise<void>;
  };
}): Promise<readonly string[]>;
export function removeWorktree(options: {
  readonly repoPath: string;
  readonly worktreePath: string;
  readonly branch: string;
}): Promise<{
  readonly errors: readonly { readonly step: string; readonly message: string }[];
}>;
export function previewMerge(
  repoPath: string,
  targetBranch: string,
  worktreeBranch: string,
): Promise<MergePreview>;
/** 并回预演撞冲突时把目标分支合进副本当前分支；退出码 1 的冲突是预期，返回 { merged: false, conflicts: true }，其他错抛。 */
export function mergeTargetIntoWorktree(
  worktreePath: string,
  targetBranch: string,
): Promise<{ readonly merged: boolean; readonly conflicts: boolean }>;
export function workingTreeChanges(
  repoPath: string,
  paths?: readonly string[] | null,
): Promise<readonly string[]>;
/** 这次并回会动到的文件：主线...分支 三点差。 */
export function filesChangedInBranch(
  repoPath: string,
  targetBranch: string,
  branch: string,
): Promise<readonly string[]>;
/** 会挡住并回的未提交改动：只看主线...分支列出的路径在主仓里脏没脏。 */
export function mergeBlockingChanges(
  repoPath: string,
  targetBranch: string,
  branch: string,
): Promise<readonly string[]>;
/** 分支里有没有主线之外的提交；命令失败按“有”算。 */
export function branchExtraCommits(
  repoPath: string,
  mainBranch: string,
  branch: string,
): Promise<boolean>;
export function diffChanges(
  repoPath: string,
  targetBranch: string,
  worktreeBranch: string,
): Promise<DiffChanges>;
/** 真合并：并回失败且主仓已进入合并（MERGE_HEAD 在）时先 git merge --abort 收场；收场成功抛带「已中止合并」的错，收场也失败则错误说明主仓可能仍停在半合并并附中止失败原因。 */
export function mergeWorktree(options: {
  readonly repoPath: string;
  readonly targetBranch: string;
  readonly branch: string;
  readonly taskId: string;
}): Promise<{ readonly preMergeHead: string; readonly mergedCommit: string }>;
export function undoMerge(options: {
  readonly repoPath: string;
  readonly targetBranch: string;
  readonly preMergeHead: string | null;
  readonly mergedCommit: string | null;
  readonly mergedAt: number | null;
  readonly now?: number;
}): Promise<{ readonly head: string }>;
export function snapshotWorktree(worktreePath: string): Promise<string>;
export function diffWorktreeTrees(
  worktreePath: string,
  leftTree: string,
  rightTree: string,
): Promise<readonly string[]>;
export function restoreWorktreeCheckpoint(worktreePath: string, tree: string): Promise<void>;
export function worktreeHasConflicts(worktreePath: string): Promise<boolean>;
export function gitTreeExists(worktreePath: string, tree: string): Promise<boolean>;
export function sameGitPath(left: string, right: string): boolean;
