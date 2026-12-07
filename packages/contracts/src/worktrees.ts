/** 工作副本契约：建、列、删、路径校验、写入撤销快照命令与状态/路径事件。 */

export const WORKTREES_STORE_SERVICE = 'worktrees:store';
export const WORKTREES_COMMAND_EVENT = 'worktrees/command';
export const WORKTREES_STATE_EVENT = 'worktrees/state';
export const WORKTREES_PATH_EVENT = 'worktrees/path';

export type WorktreeStatus = 'active' | 'missing' | 'needs_decision' | 'merged' | 'discarded';
export type WorktreePathResult = 'allowed' | 'blocked' | 'outside' | 'disclosed';

/** 工作副本动作的撤销记录；external 只登记明确不可撤回的动作。 */
export type WorktreeUndoKind = 'create' | 'overwrite' | 'delete' | 'external';
export type WorktreeUndoRisk = 'danger';
export type WorktreeUndoState = 'available' | 'merged' | 'undone' | 'stale';

export interface WorktreeUndoItem {
  readonly id: string;
  readonly worktreeId: string;
  readonly taskId: string;
  readonly memberId: string;
  /** 作用域内的绝对路径，界面只拿它显示对象，不拿它发文件操作。 */
  readonly path: string;
  readonly relativePath: string;
  /** 派活那段对话的编号；旧记录没有就空串，右栏据此只列本段对话的改动。 */
  readonly conversationId?: string;
  /** 「新建 src/a.ts」这类一句话对象，界面直接显示，不在渲染层重算。 */
  readonly label: string;
  readonly kind: WorktreeUndoKind;
  /** 现在只有危险档：恢复会覆盖或删除当前文件，必须走审批。 */
  readonly risk: WorktreeUndoRisk;
  readonly state: WorktreeUndoState;
  /** 失效原因：已合并、已撤销、副本已删、文件被改过等。 */
  readonly reason: string;
  readonly impact: string;
  readonly beforePreview: string;
  readonly afterPreview: string;
  /** 这次改动的增删行数；二进制、超过 2MB 或算不动的文件不写，界面就不显示 +N -M。 */
  readonly added?: number;
  readonly removed?: number;
  readonly createdAt: number;
  /** 撤销截止时间；到点后只能从版本历史另找路，不在这里假装还能撤。 */
  readonly deadline: number;
  readonly undoneAt: number | null;
  /** 产生动作的工具；检查点和不可撤回动作也带这个名字，界面按它筛选/说明。 */
  readonly tool?: string;
  /** 不可撤回动作固定为 false；普通写入记录是否可撤仍由 state/窗口/副本状态共同决定。 */
  readonly undoable?: boolean;
  /** 等撤回批准期间的审批卡编号；没在等时不写，界面「去批准」据此定位，不靠编号前缀猜。 */
  readonly pendingApprovalId?: string;
}

/** 开工或受控工具调用前的 git tree 检查点；选中它会把后续步骤一起撤回去。 */
export interface WorktreeCheckpointItem {
  readonly id: string;
  readonly worktreeId: string;
  readonly taskId: string;
  readonly memberId: string;
  readonly label: string;
  readonly tool: string;
  readonly tree: string;
  readonly state: WorktreeUndoState;
  readonly reason: string;
  readonly createdAt: number;
  readonly deadline: number;
  readonly undoneAt: number | null;
  /** 等回到恢复点批准期间的审批卡编号；没在等时不写，界面「去批准」据此定位。 */
  readonly pendingApprovalId?: string;
  /** 这件任务在全部恢复点里最早的一条；没有 taskId 的不标。 */
  readonly firstOfTask?: boolean;
}

/** 撤销检查点前的预览：文件清单、审批闸门和预览后版本校验值。 */
export interface WorktreeUndoPreview {
  readonly checkpointId: string;
  readonly taskId: string;
  readonly memberId: string;
  readonly label: string;
  readonly files: readonly string[];
  readonly paths: readonly string[];
  readonly requiresApproval: boolean;
  readonly blocked: boolean;
  readonly reason: string;
  readonly expectedCurrentTree: string;
  readonly createdAt: number;
}

export interface WorktreeRecord {
  readonly id: string;
  readonly taskId: string;
  readonly memberId: string;
  readonly repoPath: string;
  readonly worktreePath: string;
  readonly branch: string;
  readonly baseRef: string;
  readonly allowedPaths: readonly string[];
  readonly status: WorktreeStatus;
  readonly createdAt: number;
  /** 合并/撤销写入；第一半始终为 null。 */
  readonly mergedCommit: string | null;
  readonly preMergeHead: string | null;
  readonly mergedAt: number | null;
  readonly undoDeadline: number | null;
}

export interface WorktreeMergeInfo {
  readonly taskId: string;
  readonly targetBranch: string;
  readonly branch: string;
  readonly clean: boolean;
  readonly tree: string;
  readonly conflicts: readonly string[];
  readonly stat: string;
  readonly files: readonly string[];
  readonly message?: string;
}

/**
 * 找恢复点（findCheckpointBefore、findCheckpointForMessage）的回帧：找到的那条恢复点，
 * 或没找到的原因。原因只写原因本身，界面接「，文件退不了」、派活接「没能退回文件：」。
 */
export type WorktreeCheckpointAnchor =
  | { readonly id: string; readonly label: string; readonly createdAt: number }
  | { readonly reason: string };

/** 撤回结果：跟 notice 一样只随那一次状态发，不存库；界面按 resultId 去重，同一个结果只提示一次。 */
export type WorktreeUndoResultKind = 'done' | 'denied' | 'failed';

export interface WorktreeUndoResult {
  /** 每个结果一个新编号；界面按它去重，同一个结果只提示一次。 */
  readonly resultId: string;
  /** done（撤回了）、denied（审批没通过，含超时和成员不等了）、failed（别的原因没撤成）。 */
  readonly kind: WorktreeUndoResultKind;
  /** 受影响的撤回记录或恢复点条目编号。 */
  readonly entryId: string;
  /** 受影响文件的相对路径；恢复点为恢复点标签，记录不存在时为空串。 */
  readonly relativePath: string;
  /** 给人看的一句话：done 为空串，denied/failed 用各分支现有提示里的说法。 */
  readonly reason: string;
}

/** 撤回记录的前后全文：列表只截前 120 字，命令 undoDetail 取整段用于就地对比。beforeText 为 null 表示改之前没有这个文件。 */
export interface WorktreeUndoDetail {
  readonly id: string;
  readonly beforeText: string | null;
  readonly afterText: string;
}

export interface WorktreesStateView {
  readonly rows: readonly WorktreeRecord[];
  readonly op: string;
  readonly errors: readonly string[];
  readonly merge?: WorktreeMergeInfo;
  /** 撤回中心读到的撤销清单；已合并、已撤销、已失效的条目也留着，但都不给撤销按钮。 */
  readonly undoHistory?: readonly WorktreeUndoItem[];
  /** 开工和受控工具调用前的检查点，按时间倒序由插件给出。 */
  readonly checkpoints?: readonly WorktreeCheckpointItem[];
  /** 选中检查点后、真正撤销前的文件清单与闸门说明。 */
  readonly undoPreview?: WorktreeUndoPreview;
  /** 一次操作的结果说明，跟 merge 分开，免得把普通提示伪装成合并预演。 */
  readonly notice?: string;
  /** 一次撤回结果，跟 notice 分开：notice 照旧发，undoResult 给界面结构化去重和定位。 */
  readonly undoResult?: WorktreeUndoResult;
  /** 命令 undoDetail 带回的撤回记录前后全文，点开对比时才有，用完即走不存库。 */
  readonly undoDetail?: WorktreeUndoDetail;
  /** 找 at 之前最近的恢复点：找到给出编号、标签和打点时间，找不到说为什么没有。 */
  readonly checkpointBefore?: WorktreeCheckpointAnchor;
  /**
   * 按发话钉住的恢复点：messageId 相同、还能用的那条；找不到说为什么没有：
   * 「这句之前没有恢复点」「恢复点已超过 24 小时」「这个恢复点已经用过」
   * 「这个工作副本已经并回或放弃」，只有这四种。
   */
  readonly checkpointForMessage?: WorktreeCheckpointAnchor;
  /** 撤回记录总数：undoHistory 只带最新一页，总数给界面读「还有 N 条」。 */
  readonly undoTotal?: number;
  /** 这一页撤回记录的起点（从 0 计），界面据此往前翻页。 */
  readonly undoOffset?: number;
  /** 恢复点总数：checkpoints 只带最新一页，界面据此写「还有 N 个」。 */
  readonly checkpointTotal?: number;
  /** 这一页恢复点的起点（从 0 计）。 */
  readonly checkpointOffset?: number;
}

export interface WorktreesStateEvent {
  readonly type: typeof WORKTREES_STATE_EVENT;
  readonly pluginId: string;
  readonly state: WorktreesStateView;
}

export interface WorktreesPathEvent {
  readonly type: typeof WORKTREES_PATH_EVENT;
  readonly pluginId: string;
  readonly taskId: string;
  readonly path: string;
  readonly result: WorktreePathResult;
  readonly normalizedPath: string;
  readonly relativePath: string;
  readonly reason: string;
  readonly approvalId?: string;
  readonly at: number;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim() !== '';
}

function isStringArray(value: unknown): value is readonly string[] {
  return Array.isArray(value) && value.every((item: unknown) => typeof item === 'string');
}

function isNullableString(value: unknown): value is string | null {
  return value === null || typeof value === 'string';
}

function isNonNegativeInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0;
}

function isNullableNumber(value: unknown): value is number | null {
  return value === null || (typeof value === 'number' && Number.isFinite(value));
}

function isWorktreeStatus(value: unknown): value is WorktreeStatus {
  return (
    value === 'active' ||
    value === 'missing' ||
    value === 'needs_decision' ||
    value === 'merged' ||
    value === 'discarded'
  );
}

function isWorktreePathResult(value: unknown): value is WorktreePathResult {
  return value === 'allowed' || value === 'blocked' || value === 'outside' || value === 'disclosed';
}

function isWorktreeMergeInfo(value: unknown): value is WorktreeMergeInfo {
  if (!isRecord(value)) {
    return false;
  }
  return (
    isNonEmptyString(value['taskId']) &&
    isNonEmptyString(value['targetBranch']) &&
    isNonEmptyString(value['branch']) &&
    typeof value['clean'] === 'boolean' &&
    typeof value['tree'] === 'string' &&
    isStringArray(value['conflicts']) &&
    typeof value['stat'] === 'string' &&
    isStringArray(value['files']) &&
    (value['message'] === undefined || typeof value['message'] === 'string')
  );
}

function isWorktreeUndoKind(value: unknown): value is WorktreeUndoKind {
  return value === 'create' || value === 'overwrite' || value === 'delete' || value === 'external';
}

function isLineCount(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0;
}

function isWorktreeUndoState(value: unknown): value is WorktreeUndoState {
  return value === 'available' || value === 'merged' || value === 'undone' || value === 'stale';
}

function isWorktreeUndoResult(value: unknown): value is WorktreeUndoResult {
  if (!isRecord(value)) {
    return false;
  }
  return (
    isNonEmptyString(value['resultId']) &&
    (value['kind'] === 'done' || value['kind'] === 'denied' || value['kind'] === 'failed') &&
    isNonEmptyString(value['entryId']) &&
    typeof value['relativePath'] === 'string' &&
    typeof value['reason'] === 'string'
  );
}

function isWorktreeUndoDetail(value: unknown): value is WorktreeUndoDetail {
  if (!isRecord(value)) {
    return false;
  }
  return (
    isNonEmptyString(value['id']) &&
    isNullableString(value['beforeText']) &&
    typeof value['afterText'] === 'string'
  );
}

function isWorktreeUndoItem(value: unknown): value is WorktreeUndoItem {
  if (!isRecord(value)) {
    return false;
  }
  return (
    isNonEmptyString(value['id']) &&
    isNonEmptyString(value['worktreeId']) &&
    isNonEmptyString(value['taskId']) &&
    typeof value['memberId'] === 'string' &&
    isNonEmptyString(value['path']) &&
    isNonEmptyString(value['relativePath']) &&
    isNonEmptyString(value['label']) &&
    isWorktreeUndoKind(value['kind']) &&
    value['risk'] === 'danger' &&
    isWorktreeUndoState(value['state']) &&
    typeof value['reason'] === 'string' &&
    typeof value['impact'] === 'string' &&
    typeof value['beforePreview'] === 'string' &&
    typeof value['afterPreview'] === 'string' &&
    (value['added'] === undefined || isLineCount(value['added'])) &&
    (value['removed'] === undefined || isLineCount(value['removed'])) &&
    typeof value['createdAt'] === 'number' &&
    typeof value['deadline'] === 'number' &&
    isNullableNumber(value['undoneAt']) &&
    (value['tool'] === undefined || typeof value['tool'] === 'string') &&
    (value['undoable'] === undefined || typeof value['undoable'] === 'boolean') &&
    (value['pendingApprovalId'] === undefined || isNonEmptyString(value['pendingApprovalId']))
  );
}

function isWorktreeCheckpointItem(value: unknown): value is WorktreeCheckpointItem {
  if (!isRecord(value)) {
    return false;
  }
  return (
    isNonEmptyString(value['id']) &&
    isNonEmptyString(value['worktreeId']) &&
    isNonEmptyString(value['taskId']) &&
    typeof value['memberId'] === 'string' &&
    isNonEmptyString(value['label']) &&
    typeof value['tool'] === 'string' &&
    isNonEmptyString(value['tree']) &&
    isWorktreeUndoState(value['state']) &&
    typeof value['reason'] === 'string' &&
    typeof value['createdAt'] === 'number' &&
    typeof value['deadline'] === 'number' &&
    isNullableNumber(value['undoneAt']) &&
    (value['pendingApprovalId'] === undefined || isNonEmptyString(value['pendingApprovalId'])) &&
    (value['firstOfTask'] === undefined || typeof value['firstOfTask'] === 'boolean')
  );
}

function isWorktreeUndoPreview(value: unknown): value is WorktreeUndoPreview {
  if (!isRecord(value)) {
    return false;
  }
  return (
    isNonEmptyString(value['checkpointId']) &&
    isNonEmptyString(value['taskId']) &&
    typeof value['memberId'] === 'string' &&
    isNonEmptyString(value['label']) &&
    isStringArray(value['files']) &&
    isStringArray(value['paths']) &&
    typeof value['requiresApproval'] === 'boolean' &&
    typeof value['blocked'] === 'boolean' &&
    typeof value['reason'] === 'string' &&
    isNonEmptyString(value['expectedCurrentTree']) &&
    typeof value['createdAt'] === 'number'
  );
}

function isWorktreeCheckpointAnchor(value: unknown): value is WorktreeCheckpointAnchor {
  if (!isRecord(value)) {
    return false;
  }
  if (typeof value['reason'] === 'string') {
    return isNonEmptyString(value['reason']);
  }
  return (
    isNonEmptyString(value['id']) &&
    isNonEmptyString(value['label']) &&
    typeof value['createdAt'] === 'number'
  );
}

function isWorktreeRecord(value: unknown): value is WorktreeRecord {
  if (!isRecord(value)) {
    return false;
  }
  return (
    isNonEmptyString(value['id']) &&
    isNonEmptyString(value['taskId']) &&
    typeof value['memberId'] === 'string' &&
    isNonEmptyString(value['repoPath']) &&
    isNonEmptyString(value['worktreePath']) &&
    isNonEmptyString(value['branch']) &&
    isNonEmptyString(value['baseRef']) &&
    isStringArray(value['allowedPaths']) &&
    isWorktreeStatus(value['status']) &&
    typeof value['createdAt'] === 'number' &&
    isNullableString(value['mergedCommit']) &&
    isNullableString(value['preMergeHead']) &&
    isNullableNumber(value['mergedAt']) &&
    isNullableNumber(value['undoDeadline'])
  );
}

export function parseWorktreesStateEvent(value: unknown): WorktreesStateEvent | null {
  if (!isRecord(value) || value['type'] !== WORKTREES_STATE_EVENT) {
    return null;
  }
  const { pluginId, state } = value;
  if (!isNonEmptyString(pluginId) || !isRecord(state)) {
    return null;
  }
  const {
    rows,
    op,
    errors,
    merge,
    undoHistory,
    checkpoints,
    undoPreview,
    notice,
    checkpointBefore,
    checkpointForMessage,
    undoTotal,
    undoOffset,
    checkpointTotal,
    checkpointOffset,
    undoResult,
    undoDetail,
  } = state;
  if (
    !Array.isArray(rows) ||
    !rows.every(isWorktreeRecord) ||
    typeof op !== 'string' ||
    !isStringArray(errors) ||
    (merge !== undefined && !isWorktreeMergeInfo(merge)) ||
    (undoHistory !== undefined &&
      (!Array.isArray(undoHistory) || !undoHistory.every(isWorktreeUndoItem))) ||
    (checkpoints !== undefined &&
      (!Array.isArray(checkpoints) || !checkpoints.every(isWorktreeCheckpointItem))) ||
    (undoPreview !== undefined && !isWorktreeUndoPreview(undoPreview)) ||
    (notice !== undefined && typeof notice !== 'string') ||
    (checkpointBefore !== undefined && !isWorktreeCheckpointAnchor(checkpointBefore)) ||
    (checkpointForMessage !== undefined && !isWorktreeCheckpointAnchor(checkpointForMessage)) ||
    (undoResult !== undefined && !isWorktreeUndoResult(undoResult)) ||
    (undoDetail !== undefined && !isWorktreeUndoDetail(undoDetail))
  ) {
    return null;
  }
  return {
    type: WORKTREES_STATE_EVENT,
    pluginId,
    state: {
      rows,
      op,
      errors: [...errors],
      ...(merge === undefined ? {} : { merge }),
      ...(undoHistory === undefined ? {} : { undoHistory: [...undoHistory] }),
      ...(checkpoints === undefined ? {} : { checkpoints: [...checkpoints] }),
      ...(undoPreview === undefined ? {} : { undoPreview }),
      ...(notice === undefined ? {} : { notice }),
      ...(checkpointBefore === undefined ? {} : { checkpointBefore }),
      ...(checkpointForMessage === undefined ? {} : { checkpointForMessage }),
      ...(undoResult === undefined ? {} : { undoResult }),
      ...(undoDetail === undefined ? {} : { undoDetail }),
      ...(isNonNegativeInteger(undoTotal) ? { undoTotal } : {}),
      ...(isNonNegativeInteger(undoOffset) ? { undoOffset } : {}),
      ...(isNonNegativeInteger(checkpointTotal) ? { checkpointTotal } : {}),
      ...(isNonNegativeInteger(checkpointOffset) ? { checkpointOffset } : {}),
    },
  };
}

export function parseWorktreesPathEvent(value: unknown): WorktreesPathEvent | null {
  if (!isRecord(value) || value['type'] !== WORKTREES_PATH_EVENT) {
    return null;
  }
  const { pluginId, taskId, path, result, normalizedPath, relativePath, reason, approvalId, at } =
    value;
  if (
    !isNonEmptyString(pluginId) ||
    !isNonEmptyString(taskId) ||
    typeof path !== 'string' ||
    !isWorktreePathResult(result) ||
    typeof normalizedPath !== 'string' ||
    typeof relativePath !== 'string' ||
    typeof reason !== 'string' ||
    (approvalId !== undefined && !isNonEmptyString(approvalId)) ||
    typeof at !== 'number'
  ) {
    return null;
  }
  return {
    type: WORKTREES_PATH_EVENT,
    pluginId,
    taskId,
    path,
    result,
    normalizedPath,
    relativePath,
    reason,
    ...(approvalId === undefined ? {} : { approvalId }),
    at,
  };
}
