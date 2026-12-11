export interface ChangelogCheckResult {
  readonly ok: boolean;
  readonly message: string;
}

export declare function checkChangelogHasVersion(
  changelogText: string,
  version: string,
): ChangelogCheckResult;

export declare function checkChangelogEntry(
  changelogPath: string,
  version: string,
): ChangelogCheckResult;

export declare function removeDebugLogs(dir: string): string[];

export declare function releaseDirArgOf(root: string, buildDir?: string): string[];

export declare function releaseCommitOf(
  git: (args: string[], cwd: string) => string,
  dir?: string,
): string;

export interface BuildState {
  readonly commit: string;
  readonly status: string;
  readonly dirty: boolean;
  readonly mainHead: string;
}

export declare function buildStateOf(
  git: (args: string[], cwd: string) => string,
  root: string,
  dir?: string,
): BuildState;

export declare function buildHeadNoteOf(state: {
  readonly commit: string;
  readonly mainHead: string;
}): string;

export interface ElectronBuildOptions {
  readonly dir: boolean;
  readonly x64: boolean;
  readonly projectDir: string;
  readonly config: { readonly directories: { readonly output: string } };
}

export declare function electronBuildOptionsOf(dir: string): ElectronBuildOptions;
