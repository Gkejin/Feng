export declare const IDLE_DIRECTORY: string;
export declare const IDLE_CAP: number;
export declare function idleName(now?: number): string;
export declare function sortIdleNames(names: readonly string[]): string[];
export declare function overCap(names: readonly string[], cap?: number): string[];
type RunGit = (args: string[], options?: { cwd?: string }) => Promise<unknown>;
export declare function parkWorktree(options: {
  row: { repoPath: string; worktreePath: string; branch?: string };
  idleRoot: string;
  runGit: RunGit;
  now?: number;
}): Promise<string>;
export declare function takeIdleWorktree(options: {
  repoPath: string;
  worktreePath: string;
  branch: string;
  baseRef: string;
  idleRoot: string;
  list: (dir: string) => Promise<readonly string[]>;
  sourceRepoOf: (dir: string) => Promise<string | null>;
  runGit: RunGit;
}): Promise<{ reusedFrom: string } | null>;
