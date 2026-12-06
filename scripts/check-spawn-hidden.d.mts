/** 一处漏 windowsHide 的起进程写法。 */
export interface SpawnCallProblem {
  readonly file: string;
  readonly line: number;
  readonly name: string;
  readonly message: string;
}

/** 默认扫的范围：产品源码。 */
export declare const SCAN_ROOTS: readonly string[];

/** 一份源码里起进程的写法漏没漏 windowsHide，返回问题清单（空数组表示没问题）。 */
export declare function spawnCallProblems(source: string, file?: string): SpawnCallProblem[];

/** 收范围内要看的源码文件（相对仓库根）。 */
export declare function collectSourceFiles(roots?: readonly string[], root?: string): string[];

/** 扫一圈，返回所有漏 windowsHide 的地方。 */
export declare function checkSpawnHidden(
  roots?: readonly string[],
  root?: string,
): SpawnCallProblem[];
