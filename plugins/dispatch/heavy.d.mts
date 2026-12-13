/** 认重活：会拉起整套界面跑测试的件、出测试版的件是重活；'独占' 要改 tests/e2e/ 以外的代码再跑，'副本' 只读或验收，'副本写' 只改 tests/e2e/ 的改写件（重活一次一件但不独占），null 不是重活。 */
export function heavyModeOf(task?: unknown): '独占' | '副本' | '副本写' | null;
/** 这件活是不是在 Feng 仓库里干：repoPath 没写按 Feng 算。 */
export function inFengRepo(task?: unknown): boolean;
