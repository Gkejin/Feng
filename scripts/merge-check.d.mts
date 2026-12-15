/** package.json 的 typecheck 脚本里的 -p 工程清单。 */
export function typecheckProjects(typecheckScript: string): string[];
/** tsc 输出里报错的文件（正斜杠、去重）。 */
export function errorFilesOf(output: string): string[];
/** 一个工程的增量缓存文件名。 */
export function buildInfoName(project: string): string;
/** `git worktree list --porcelain` 里检出着这条分支的目录；没有返回 null。 */
export function worktreeOf(porcelain: string, branch: string): string | null;
/** 改到的文件 → 要跑哪几项、各带哪些文件。 */
export function selectChecks(
  changed: readonly string[],
  existing?: readonly string[],
): { id: string; files: string[] }[];
/** 各项的中文名。 */
export const CHECK_NAMES: Record<string, string>;
/** 单测输出里没过的测试文件。 */
export function failedTestFilesOf(output: string): string[];
/** 入口指进 dist/ 却没编译的 workspace 包。 */
export function unbuiltPackages(cwd: string): string[];
/** 改了插件 .mjs 时跑的三份插件边界单测。 */
export const PLUGIN_BOUNDARY_TESTS: string[];
/** 改了插件界面或外壳 main.ts 时跑的外壳放行单测。 */
export const SHELL_ALLOWED_OPS: string;
