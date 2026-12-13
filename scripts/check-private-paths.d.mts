/**
 * 本机私人词表：不进 Git 的 运行数据/私人词.txt（或 FENG_PRIVATE_WORDS 指的文件），一行一个、`#` 开头是注释，
 * 返回小写后的词；没有这个文件返回空数组。
 */
export function loadPrivateWords(env?: Record<string, string | undefined>): string[];

/** 返回「文件:行: 说明」，只看公开源码，不看依赖、产物、运行数据和链接。 */
export function privatePathProblems(
  repoRoot: string,
  username?: string,
  privateWords?: readonly string[],
): string[];

/** 只查给定文件（提交钩子传进的暂存文件），检测规则和全仓库一致。 */
export function privatePathProblemsInFiles(
  files: readonly string[],
  username?: string,
  privateWords?: readonly string[],
): string[];
