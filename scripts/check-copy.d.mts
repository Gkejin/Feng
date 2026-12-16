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
/** 只在界面源码和插件清单里查的退役叫法（口头说法等）。 */
export const UI_RETIRED_NAMES: Readonly<Record<string, string>>;
/** 复述控件意思、界面上不该单独出现的字。 */
export const ECHO_LABELS: readonly string[];
/** 一份界面源码里的口头说法、复述字和快捷键原文，每处一句「行号: 说明」。 */
export function uiCopyIssues(text: string): string[];
/** 这个相对仓库根的路径是不是会画到界面上的源码（apps/ui/src、plugins/*\/client）。 */
export function isUiSource(name: string): boolean;
