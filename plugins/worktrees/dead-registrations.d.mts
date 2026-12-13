export const INITIALIZING_LOCK_REASON: string;

export function pruneDeadInitializingWorktrees(options: {
  readonly repoPaths: readonly string[];
  /** 工作副本数据目录的几种写法，第一个是作用域内路径。 */
  readonly roots: readonly string[];
  exists(path: string): Promise<boolean>;
  readonly caseInsensitive?: boolean;
}): Promise<{
  readonly cleaned: readonly { readonly repoPath: string; readonly path: string }[];
  readonly errors: readonly string[];
}>;

export function formatDeadRegistrationNotice(
  cleaned: readonly { readonly repoPath: string; readonly path: string }[],
): string;
