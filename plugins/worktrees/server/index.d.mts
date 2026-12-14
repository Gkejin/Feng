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

/** 等这次装载的后台启动对账跑完（装载本身不等它）；没装载过或已跑完立即返回，从不抛错。 */
export function whenStartupReconciled(ctx: Record<string, unknown>): Promise<void>;

/**
 * 撤回中心一页的条数：状态只带最新这一页（undoHistory/checkpoints）和总数 undoTotal，
 * 更早的记录用命令 undoHistoryPage 带 offset 往前取，状态里回的 undoOffset 就是这一页的起点。
 */
export const UNDO_PAGE_SIZE: number;

/** 撤回记录分页：limit 不给就整表读，offset 跳过最新的若干条去取更早的。 */
export interface WorktreeUndoPageQuery {
  readonly limit?: number;
  readonly offset?: number;
  /** 跳过 relative_path 等于这个标记的条目（撤回中心用它排除恢复点）。 */
  readonly excludeRelativePath?: string;
  /** 只取 relative_path 等于这个值的条目（恢复点按哨兵单独分页），跟 excludeRelativePath 互斥。 */
  readonly relativePath?: string;
}

/** 撤回记录计数的口径：和分页一样能排除恢复点。 */
export interface WorktreeUndoCountQuery {
  readonly excludeRelativePath?: string;
  /** 只数 relative_path 等于这个值的条目（恢复点按哨兵单独计数）。 */
  readonly relativePath?: string;
}

/** 插件从 store 服务读撤回记录的两个口：分页读一页、单独求总数。 */
export interface WorktreesUndoReadStore {
  listUndo(worktreeId?: string, page?: WorktreeUndoPageQuery): readonly unknown[];
  countUndo(worktreeId?: string, options?: WorktreeUndoCountQuery): number;
  /** 恢复点里每件任务最早一条的编号，没有 taskId 的不算。 */
  listCheckpointFirstIds(relativePath: string): readonly string[];
}

/** 翻更早撤回记录的命令：offset 是要跳过的条数，不认负数。 */
export interface WorktreesUndoPageCommand {
  readonly op: 'undoHistoryPage';
  readonly offset?: number;
}

/** 翻更早恢复点的命令：offset 是要跳过的条数，不认负数。 */
export interface WorktreesCheckpointPageCommand {
  readonly op: 'checkpointHistoryPage';
  readonly offset?: number;
}

/** 看撤回记录的前后全文：id 是撤回记录编号，全文直接从记录取，不读文件。 */
export interface WorktreesUndoDetailCommand {
  readonly op: 'undoDetail';
  readonly id: string;
}

/**
 * 撤回落盘后写状态：写失败重试两次，仍失败返回 null，由调用方提醒文件已回退但记录没改过来。
 * 文件早已回退、记录仍可撤时也用它补标，不重复动文件。
 */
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

/** 登记的任务号去掉派活建副本时加的「center-」前缀，再拿去和任务中心的任务号比。 */
export function centerTaskIdOf(taskId: string): string;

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
