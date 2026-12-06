export interface WorktreesExecResult {
  readonly code: number | null;
  readonly stdout: string;
  readonly stderr: string;
  readonly timedOut?: boolean;
}

export interface WorktreesExec {
  run(
    command: string,
    args: readonly string[],
    options?: { readonly cwd?: string; readonly timeoutMs?: number },
  ): Promise<WorktreesExecResult>;
}

export interface WorktreesPluginResources {
  readonly dataDir: string;
  readonly exec?: WorktreesExec;
  readonly file: {
    open(path: string): Promise<{
      write(text: string): Promise<void>;
      dispose(): void;
    }>;
  };
}

export default function apply(
  ctx: Record<string, unknown>,
  resources: WorktreesPluginResources,
): Promise<void>;

/** 撤回落盘后写状态：写失败重试两次，仍失败返回 null，由调用方提醒文件已回退但记录没改过来。 */
export interface WorktreeUndoRetryStore {
  updateUndo(
    id: string,
    update: { readonly state: 'undone'; readonly reason: string; readonly undoneAt: number },
  ): unknown;
}

export function markUndoneWithRetry(
  store: WorktreeUndoRetryStore,
  id: string,
  undoneAt?: number,
): unknown;

/** 合并副本的过期时刻：写了截止就照写，否则按任务合并时间或登记时间加一天。 */
export interface WorktreeExpireRow {
  readonly undoDeadline?: number | null;
  readonly mergedAt?: number | null;
  readonly createdAt?: number | null;
}
export function expireDeadlineOf(
  row: WorktreeExpireRow,
  taskMerge?: { readonly at?: number } | null,
): number | null;

export interface StaleCopyRow {
  readonly id?: string;
  readonly taskId: string;
  readonly branch: string;
  readonly status?: string;
  readonly mergedAt?: number | null;
  readonly [key: string]: unknown;
}
export interface StaleCopyTask {
  readonly id: string;
  readonly status?: string;
  readonly merge?: { readonly status?: string } | null;
  readonly [key: string]: unknown;
}
export interface StaleCopyKeep {
  readonly taskId: string;
  readonly branch: string;
}
/** 启动对账挑出要清的旧副本：任务已通过/作废、分支没有主线之外的提交。 */
export function planStaleCopyCleanup(
  rows: readonly StaleCopyRow[],
  tasks: readonly StaleCopyTask[],
  extraCommitsOf: (row: StaleCopyRow) => boolean | Promise<boolean>,
): Promise<{ readonly clean: readonly StaleCopyRow[]; readonly keep: readonly StaleCopyKeep[] }>;
/** 旧副本对账提醒：清掉的数量 + 留着的任务号和分支名。 */
export function formatStaleCopyNotice(
  kept: readonly StaleCopyKeep[],
  removedCount?: number,
): string;
