export interface BuildDirDeps {
  /** 成功返回 stdout，失败抛异常；cwd 由调用方按仓库传。 */
  git(args: string[], cwd: string): string;
  /** 在出包目录里装依赖，失败抛异常。 */
  install(dir: string): void;
  log?(message: string): void;
  now?(): number;
}

export interface PreparedBuildDir {
  readonly dir: string;
  readonly commit: string;
  readonly created: boolean;
  readonly switched: boolean;
  readonly reinstalled: boolean;
  readonly elapsedMs: number;
}

export function buildDirOf(root: string): string;

/** 端到端副本目录，与出包目录同级、互不干扰。 */
export function e2eDirOf(root: string): string;

export function versionInfoOf(
  head: string,
  status: string,
): { readonly commit: string; readonly dirty: boolean };

export function ensureBuildDir(options: {
  readonly root: string;
  readonly commit?: string;
  readonly dir?: string;
  readonly deps: BuildDirDeps;
}): Promise<PreparedBuildDir>;
