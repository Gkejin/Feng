/**
 * 工作副本写入撤销的纯判据：只认风留下的快照，不扫目录、不猜用户文件。
 * 这里不碰 fs、不跑命令；真正落盘和审批由 server/index.mjs 调受控接口完成。
 */
import { Buffer } from 'node:buffer';
import { createHash } from 'node:crypto';
import { isInside } from './paths.mjs';

export const UNDO_WINDOW_MS = 24 * 60 * 60 * 1000;
export const MAX_UNDO_SNAPSHOT_BYTES = 256 * 1024;
/** 复用现有 undo 表存检查点与不可撤回动作；这两个哨兵只存在于 relative_path，不进界面。 */
export const CHECKPOINT_RECORD_MARKER = '__worktree_checkpoint_v1__';
export const NON_UNDOABLE_RECORD_MARKER = '__worktree_non_undoable_v1__';
const PREVIEW_LENGTH = 120;

export function sha256(text) {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

/** 二进制或被替换字符污染的内容不能按文本快照恢复，宁可不写也不留假快照。 */
export function isTextSnapshotSafe(text) {
  return !text.includes('\uFFFD');
}

export function snapshotTooLarge(text) {
  return text !== null && Buffer.byteLength(text, 'utf8') > MAX_UNDO_SNAPSHOT_BYTES;
}

/** 增删行数只给界面做「+N -M」提示，算不动就不写，不猜。 */
export const MAX_DIFF_BYTES = 2 * 1024 * 1024;
/** 逐行最长公共子序列的格子上限；超过就把中间整段当作全删全增，方向不会错，只是可能多算。 */
const MAX_DIFF_CELLS = 4_000_000;

/** 含 NUL 的内容按二进制处理：行数没有意义，也不该拿它算差异。 */
export function isBinaryText(text) {
  return text.includes('\u0000');
}

function splitTextLines(text) {
  if (text === '') {
    return [];
  }
  const lines = text.split('\n');
  if (lines[lines.length - 1] === '') {
    lines.pop();
  }
  // CRLF 和 LF 的同一行算同一行，否则整份文件都会被当成改动。
  return lines.map((line) => (line.endsWith('\r') ? line.slice(0, -1) : line));
}

/** 两段行的最长公共子序列长度；只留两行滚动数组，不按文件行数开方阵。 */
function commonLineCount(before, after) {
  const width = after.length + 1;
  let previous = new Uint32Array(width);
  let current = new Uint32Array(width);
  for (let i = 1; i <= before.length; i += 1) {
    const line = before[i - 1];
    for (let j = 1; j <= after.length; j += 1) {
      current[j] =
        line === after[j - 1] ? previous[j - 1] + 1 : Math.max(previous[j], current[j - 1]);
    }
    const swap = previous;
    previous = current;
    current = swap;
    current.fill(0);
  }
  return previous[after.length];
}

/** 按行算增删：先切掉公共前后缀，中间用最长公共子序列对齐，剩下的就是新增和删除的行数。 */
export function lineDiffCounts(beforeText, afterText) {
  if (typeof beforeText !== 'string' || typeof afterText !== 'string') {
    return null;
  }
  if (isBinaryText(beforeText) || isBinaryText(afterText)) {
    return null;
  }
  if (
    Buffer.byteLength(beforeText, 'utf8') > MAX_DIFF_BYTES ||
    Buffer.byteLength(afterText, 'utf8') > MAX_DIFF_BYTES
  ) {
    return null;
  }
  const before = splitTextLines(beforeText);
  const after = splitTextLines(afterText);
  let start = 0;
  while (start < before.length && start < after.length && before[start] === after[start]) {
    start += 1;
  }
  let endBefore = before.length;
  let endAfter = after.length;
  while (endBefore > start && endAfter > start && before[endBefore - 1] === after[endAfter - 1]) {
    endBefore -= 1;
    endAfter -= 1;
  }
  const removedLines = before.slice(start, endBefore);
  const addedLines = after.slice(start, endAfter);
  if (
    removedLines.length === 0 ||
    addedLines.length === 0 ||
    removedLines.length * addedLines.length > MAX_DIFF_CELLS
  ) {
    return { added: addedLines.length, removed: removedLines.length };
  }
  const common = commonLineCount(removedLines, addedLines);
  return { added: addedLines.length - common, removed: removedLines.length - common };
}

/** 撤销记录本身的增删行数：新建文件 removed 为 0，删除文件 added 为 0；算不动返回 null。 */
export function undoLineCounts(entry) {
  const beforeText = typeof entry.beforeText === 'string' ? entry.beforeText : '';
  const afterText = typeof entry.afterText === 'string' ? entry.afterText : '';
  const counts = lineDiffCounts(beforeText, afterText);
  if (counts === null) {
    return null;
  }
  if (entry.kind === 'create') {
    return { added: counts.added, removed: 0 };
  }
  if (entry.kind === 'delete') {
    return { added: 0, removed: counts.removed };
  }
  return counts;
}

/** 现有文件被覆盖才留上一版；新建文件记为 create，撤销时删掉本次新建的那一版。 */
export function classifyWrite(beforeText) {
  return { kind: beforeText === null ? 'create' : 'overwrite', risk: 'danger' };
}

export function undoLabel(entry) {
  const verb = entry.kind === 'create' ? '新建' : entry.kind === 'delete' ? '删除' : '覆盖';
  return `${verb} ${entry.relativePath}`;
}

export function undoImpact(entry) {
  if (entry.kind === 'create') {
    return '撤回会删除本次新建的文件，回到没有这个文件的状态';
  }
  if (entry.kind === 'delete') {
    return '撤回会恢复本次删除的文件';
  }
  return '撤回会用写入前的版本覆盖当前文件，当前内容会被替换';
}

/**
 * 撤销前的门槛：记录可用、副本还在且未合并、没过窗口、文件还在、当前内容还是风刚写的那一版。
 * 任何一条不满足都报错，不用 git 猜、也不碰用户未跟踪的文件。
 * 例外：文件已经回到写入前那一版（新建文件的写入前状态就是「文件不在」），说明上次写回成功
 * 而记录没标上，回 needsRelabel 让调用方只补标记录，不再报「文件后来又被改过」。
 */
export function canUndoWrite({ entry, row, currentText, now = Date.now() }) {
  if (entry.state !== 'available') {
    return { ok: false, reason: entry.reason || '这条撤回记录已经失效' };
  }
  if (row.status !== 'active') {
    return { ok: false, reason: '工作副本已并回或放弃，改动已不在副本里，不能从这里撤回' };
  }
  if (now >= entry.deadline) {
    return { ok: false, reason: '已过撤回窗口，请从版本历史另找路' };
  }
  if (!isInside(row.worktreePath, entry.path)) {
    return { ok: false, reason: '撤回记录的路径不在当前工作副本内' };
  }
  const alreadyUndone =
    entry.kind === 'create'
      ? currentText === null
      : currentText !== null &&
        typeof entry.beforeHash === 'string' &&
        sha256(currentText) === entry.beforeHash;
  if (alreadyUndone) {
    return { ok: false, reason: '这条早就撤回了，记录还没标上', needsRelabel: true };
  }
  if (currentText === null) {
    return { ok: false, reason: '文件已经不在了，没法撤回' };
  }
  if (sha256(currentText) !== entry.afterHash) {
    return { ok: false, reason: '文件后来又被改过，撤回会盖掉新改动，这次没撤回' };
  }
  return { ok: true, reason: '' };
}

/** 危险档走现有审批队列：卡上写清对象、路径、影响和不批的后果。 */
export function buildUndoApprovalCard(entry, row, approvalId) {
  return {
    id: `card-${approvalId}`,
    taskId: entry.taskId,
    approvalId,
    source: 'guard',
    type: 'approval',
    category: 'delete',
    command: `恢复工作副本文件 ${entry.relativePath}`,
    paths: [entry.path],
    workCopy: row.worktreePath,
    reversible: true,
    why: '撤回中心要恢复成员在工作副本里的改动，可能覆盖或删除当前文件',
    ifNot: '不批准就保留当前内容，这次撤回不执行',
    alternative: '不撤回；先把当前文件另存一份，再从撤回中心重试',
    sessionSkipAvailable: false,
  };
}

function metadataOf(entry, marker) {
  if (entry.relativePath !== marker || typeof entry.beforeText !== 'string') {
    return null;
  }
  try {
    const value = JSON.parse(entry.beforeText);
    return isRecord(value) ? value : null;
  } catch {
    return null;
  }
}

function isRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function isCheckpointRecord(entry) {
  return metadataOf(entry, CHECKPOINT_RECORD_MARKER) !== null;
}

export function isNonUndoableRecord(entry) {
  return metadataOf(entry, NON_UNDOABLE_RECORD_MARKER) !== null;
}

/** 检查点条目给界面只带 tree 哈希和说明，不把快照内容推过 IPC。 */
export function toCheckpointItem(entry) {
  const meta = metadataOf(entry, CHECKPOINT_RECORD_MARKER);
  if (meta === null || typeof meta['tree'] !== 'string' || meta['tree'] === '') {
    return null;
  }
  return {
    id: entry.id,
    worktreeId: entry.worktreeId,
    taskId: entry.taskId,
    memberId: entry.memberId,
    label: typeof meta['label'] === 'string' ? meta['label'] : '工具调用前恢复点',
    tool: typeof meta['tool'] === 'string' ? meta['tool'] : 'controlled-tool',
    tree: meta['tree'],
    state: entry.state,
    reason: entry.reason,
    createdAt: entry.createdAt,
    deadline: entry.deadline,
    undoneAt: entry.undoneAt,
  };
}

/** 给界面的条目只带预览和影响，不把整份文件内容推过 IPC。 */
export function toUndoItem(entry) {
  const external = metadataOf(entry, NON_UNDOABLE_RECORD_MARKER);
  if (external !== null) {
    return {
      id: entry.id,
      worktreeId: entry.worktreeId,
      taskId: entry.taskId,
      memberId: entry.memberId,
      path: entry.path,
      relativePath: typeof external['relativePath'] === 'string' ? external['relativePath'] : '',
      conversationId: entry.conversationId ?? '',
      label: typeof external['label'] === 'string' ? external['label'] : '不可撤回动作',
      kind: 'external',
      risk: 'danger',
      state: 'stale',
      reason: entry.reason,
      impact: '不可撤回：这个动作没有工作副本恢复点可以恢复',
      beforePreview: '',
      afterPreview: '',
      createdAt: entry.createdAt,
      deadline: entry.deadline,
      undoneAt: entry.undoneAt,
      tool: typeof external['tool'] === 'string' ? external['tool'] : 'external',
      undoable: false,
    };
  }
  const counts = undoLineCounts(entry);
  return {
    id: entry.id,
    worktreeId: entry.worktreeId,
    taskId: entry.taskId,
    memberId: entry.memberId,
    path: entry.path,
    relativePath: entry.relativePath,
    conversationId: entry.conversationId ?? '',
    label: undoLabel(entry),
    kind: entry.kind,
    risk: entry.risk,
    state: entry.state,
    reason: entry.reason,
    impact: undoImpact(entry),
    beforePreview: (entry.beforeText ?? '').slice(0, PREVIEW_LENGTH),
    afterPreview: entry.afterText.slice(0, PREVIEW_LENGTH),
    ...(counts === null ? {} : { added: counts.added, removed: counts.removed }),
    createdAt: entry.createdAt,
    deadline: entry.deadline,
    undoneAt: entry.undoneAt,
    tool: 'worktree-write',
    undoable: entry.state === 'available',
  };
}

/** 检查点恢复也走现有危险档审批；卡上列出预览出来的全部绝对路径。 */
export function buildCheckpointApprovalCard(checkpoint, row, approvalId, paths) {
  return {
    id: `card-${approvalId}`,
    taskId: checkpoint.taskId,
    approvalId,
    source: 'guard',
    type: 'approval',
    category: 'delete',
    command: `回到工作副本恢复点：${checkpoint.label}`,
    paths,
    workCopy: row.worktreePath,
    reversible: true,
    why: `撤回中心要撤回恢复点后的 ${paths.length} 个文件，可能覆盖或删除当前内容`,
    ifNot: '不批准就保留当前内容，这次撤回不执行',
    alternative: '不撤回；先保存当前改动，再从撤回中心重试',
    sessionSkipAvailable: false,
  };
}
