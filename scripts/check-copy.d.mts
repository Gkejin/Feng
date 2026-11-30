/** 一行源码里数字和汉字紧挨着的毛病，每处一句；注释行、写了「文案检查：放行」的行不看。 */
export function copySpacingIssues(line: string): string[];
/** 扫整个仓库会显示给人的源码，返回「文件:行: 说明」。 */
export function copySpacingProblems(repoRoot: string): string[];
