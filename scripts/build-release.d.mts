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
