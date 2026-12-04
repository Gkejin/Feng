/** 认重活：会拉起整套界面跑测试的件、出测试版的件是重活；'独占' 改代码的，'副本' 只读或验收，null 不是重活。 */
export function heavyModeOf(task?: unknown): '独占' | '副本' | null;
