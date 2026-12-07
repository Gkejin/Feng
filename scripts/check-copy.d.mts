/** 一行源码里数字和汉字紧挨着的毛病，每处一句；注释行、写了「文案检查：放行」的行不看。 */
export function copySpacingIssues(line: string): string[];
/** 扫整个仓库会显示给人的源码，返回「文件:行: 说明」。 */
export function copySpacingProblems(repoRoot: string): string[];
/** 改掉的旧叫法 → 现在的名字。 */
export const RETIRED_NAMES: Readonly<Record<string, string>>;
/** 一份源码里还在用的旧叫法，每处一句「行号: 说明」；aliases、keywords 数组和注释不查。 */
export function retiredNameIssues(text: string): string[];
/** 插件客户端标题和清单名字不一致的地方，每处一句；没有 package.json 或取不到 title 的跳过。 */
export function pluginTitleIssues(repoRoot: string): string[];
/** 只查传进来的这些文件（绝对路径或相对仓库根），返回「文件:行: 说明」。 */
export function copySpacingProblemsInFiles(repoRoot: string, files: readonly string[]): string[];
