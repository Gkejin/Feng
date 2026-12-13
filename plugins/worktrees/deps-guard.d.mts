/** 主仓依赖防护要用的受控文件接口（基座 ctx.fs 的一部分）。 */
export interface DepsGuardFs {
  exists(path: string): Promise<boolean>;
  list(path: string): Promise<string[]>;
  realpath(path: string): Promise<string>;
  remove(
    path: string,
    options?: { readonly recursive?: boolean; readonly force?: boolean },
  ): Promise<void>;
  linkDirectory(path: string, target: string): Promise<void>;
}

/** 主仓里解析进副本的一条依赖链接。name 为空表示整个 node_modules 被改写。 */
export interface HijackedDependencyLink {
  readonly directory: string;
  readonly name: string;
  readonly path: string;
  /** 链接的真实落点相对副本根的路径，改回时拼到主仓根下。 */
  readonly relativeTarget: string;
}

export interface RepairedDependencyLink extends HijackedDependencyLink {
  readonly target: string;
}

export interface FailedDependencyLink extends HijackedDependencyLink {
  readonly reason: string;
}

export function isInsideDirectory(root: string, child: string, caseInsensitive?: boolean): boolean;

export function findHijackedDependencyLinks(options: {
  readonly fs: DepsGuardFs;
  readonly repoPath: string;
  readonly worktreePath: string;
  readonly directories?: readonly string[];
  readonly caseInsensitive?: boolean;
}): Promise<readonly HijackedDependencyLink[]>;

export function repairHijackedDependencyLinks(options: {
  readonly fs: DepsGuardFs;
  readonly repoPath: string;
  readonly worktreePath: string;
  readonly hijacked: readonly HijackedDependencyLink[];
  readonly caseInsensitive?: boolean;
}): Promise<{
  readonly repaired: readonly RepairedDependencyLink[];
  readonly failed: readonly FailedDependencyLink[];
}>;

export function unlinkWorktreeLinks(options: {
  readonly fs: DepsGuardFs;
  readonly worktreePath: string;
  readonly caseInsensitive?: boolean;
}): Promise<{ readonly unlinked: readonly string[]; readonly errors: readonly string[] }>;

export function prepareWorktreeRemoval(options: {
  readonly fs: DepsGuardFs;
  readonly repoPath: string;
  readonly worktreePath: string;
  readonly directories?: readonly string[];
  readonly caseInsensitive?: boolean;
}): Promise<{
  readonly repaired: readonly RepairedDependencyLink[];
  readonly failed: readonly FailedDependencyLink[];
  readonly unlinked: readonly string[];
  readonly errors: readonly string[];
  /** true 表示这次不能删目录（主仓有改不回的链接，或副本里有链接拆不掉）。 */
  readonly blocked: boolean;
}>;

export function formatRepairNotice(repaired: readonly RepairedDependencyLink[]): string;
