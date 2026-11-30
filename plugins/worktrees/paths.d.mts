export interface PathCheckResult {
  readonly result: 'allowed' | 'blocked' | 'outside';
  readonly normalizedPath: string;
  readonly relativePath: string;
  readonly reason: string;
}

export interface PathResolution {
  readonly path: string;
  readonly originalPath: string;
  readonly normalized: boolean;
  readonly exists: boolean;
}

export interface PathExecLike {
  run(
    command: string,
    args: readonly string[],
    options?: { readonly cwd?: string; readonly timeoutMs?: number },
  ): Promise<{
    readonly code: number | null;
    readonly stdout: string;
    readonly stderr: string;
    readonly timedOut?: boolean;
  }>;
}

export interface PathDeps {
  readonly exec: PathExecLike;
  readonly fs?: { realpath(path: string): Promise<string> } | null;
}

export function normalizePath(input: string, base?: string, caseInsensitive?: boolean): string;
export function configurePathDeps(deps: PathDeps): void;
export function resolvePathForRepo(input: string, base?: string): Promise<PathResolution>;
export function pathExistsForRepo(input: string, base?: string): Promise<boolean>;
export function relativeTo(root: string, candidate: string): string;
export function isInside(root: string, candidate: string, caseInsensitive?: boolean): boolean;
export function sanitizeBranchPart(taskId: string, maxLength?: number): string;
export function branchNameFor(taskId: string, usedBranches?: readonly string[]): string;
export function taskDirectory(taskId: string): string;
export function checkWritePath(options: {
  readonly worktreePath: string;
  readonly candidatePath: string;
  readonly allowedPaths: readonly string[];
  readonly caseInsensitive?: boolean;
}): PathCheckResult;
