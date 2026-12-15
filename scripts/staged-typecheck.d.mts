/** package.json 的 typecheck 脚本里的 -p 工程清单。 */
export function typecheckProjects(typecheckScript: string): string[];
/** tsc 输出里报错的文件（相对仓库根、正斜杠、去重）。 */
export function errorFilesOf(output: string): string[];
/** 这些报错挡不挡；不挡的列进 warn 只提醒。 */
export function blockingOf(
  errorFiles: readonly string[],
  checks: {
    staged: readonly string[];
    hasStagedChange: (file: string) => boolean;
    isTrackedClean: (file: string) => boolean;
  },
): { block: boolean; warn: string[] };
