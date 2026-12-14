import { basename, dirname, join } from 'node:path';
import {
  addWorktree,
  branchExtraCommits,
  configureGitDeps,
  currentBranch,
  diffChanges,
  diffWorktreeTrees,
  gitHead,
  gitTreeExists,
  listBranches,
  listWorktrees,
  linkWorktreeDependencies,
  mergeTargetIntoWorktree,
  mergeWorktree,
  previewMerge,
  removeWorktree,
  restoreWorktreeCheckpoint,
  runGit,
  runGitWithStatus,
  sameGitPath,
  snapshotWorktree,
  STARTUP_LOCK_RETRY,
  undoMerge,
  withGitLockRetry,
  workspaceDirectories,
  worktreeHasConflicts,
} from '../git.mjs';
import {
  findHijackedDependencyLinks,
  formatRepairNotice,
  prepareWorktreeRemoval,
  repairHijackedDependencyLinks,
} from '../deps-guard.mjs';
import {
  IDLE_DIRECTORY,
  IDLE_CAP,
  overCap,
  parkWorktree,
  takeIdleWorktree,
} from '../idle-pool.mjs';
import {
  formatDeadRegistrationNotice,
  pruneDeadInitializingWorktrees,
} from '../dead-registrations.mjs';
import {
  branchNameFor,
  checkWritePath,
  configurePathDeps,
  normalizePath,
  resolvePathForRepo,
  taskDirectory,
} from '../paths.mjs';
import {
  buildCheckpointApprovalCard,
  buildUndoApprovalCard,
  canUndoWrite,
  CHECKPOINT_RECORD_MARKER,
  classifyWrite,
  isCheckpointRecord,
  isNonUndoableRecord,
  isTextSnapshotSafe,
  NON_UNDOABLE_RECORD_MARKER,
  sha256,
  snapshotTooLarge,
  toCheckpointItem,
  toUndoItem,
  UNDO_WINDOW_MS,
} from '../undo.mjs';
import { formatErrors, configureStateDeps, reconcileRecords } from '../state.mjs';

const WORKTREES_COMMAND_EVENT = 'worktrees/command';
const WORKTREES_STATE_EVENT = 'worktrees/state';
const WORKTREES_PATH_EVENT = 'worktrees/path';
const APPROVAL_COMMAND_EVENT = 'approvals/command';
const APPROVAL_STATE_EVENT = 'approvals/state';
const APPROVAL_DECISION_EVENT = 'approvals/decision';
const AUDIT_ENTRY_EVENT = 'audit/entry';
const DISCLOSURE_APPROVAL_TYPE = 'disclosure';
const APPROVAL_SESSION = 'worktrees';
const DAY_MS = 24 * 60 * 60 * 1000;
const EXPIRE_CHECK_MS = 60 * 60 * 1000;
const PLUGIN_ID = 'worktrees';
/** 等撤回审批的超时：10 分钟没结果按不批结掉，别让界面一直转圈；单测用 resources 调小。 */
const UNDO_APPROVAL_TIMEOUT_MS = 10 * 60 * 1000;
const UNDO_APPROVAL_TIMEOUT_REASON = '撤回等审批超时，没执行';
const UNDO_APPROVAL_UNLOAD_REASON = '审批插件已卸载，撤回没执行';
const APPROVALS_PLUGIN_ID = 'approvals';
const PLUGIN_UNLOADED_EVENT = 'plugin/unloaded';
/**
 * 撤回中心一页的条数：状态只带最新这一页和总数，更早的记录按 offset 分页取，
 * 免得记录越攒越多时状态一次推几十万条，也免得旧记录被写死的上限挡住看不到。
 */
export const UNDO_PAGE_SIZE = 200;
/** 任务中心服务名：和派活读的是同一个，借基座 reflect 取，不新增清单依赖。 */
const TASK_CENTER_SERVICE = 'task-board:center';

function isRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** 时长从 resources 读毫秒数，没给或不是有限非负就照默认；单测据此把超时调小。 */
function durationFromResources(resources, key, fallback) {
  const given = isRecord(resources) ? resources[key] : undefined;
  return typeof given === 'number' && Number.isFinite(given) && given >= 0 ? given : fallback;
}

function str(value, fallback = '') {
  return typeof value === 'string' && value !== '' ? value : fallback;
}

function stringArray(value) {
  if (!Array.isArray(value)) {
    return [];
  }
  return value.filter((item) => typeof item === 'string');
}

function messageOf(error) {
  return error instanceof Error ? error.message : String(error);
}

/** 关库或卸载竞态里 SQLite 抛出的已收尾错误：在途异步回调落入 emitState 时按已收尾静默退出。 */
function isStoreClosedError(error) {
  const text = messageOf(error).toLowerCase();
  return text.includes('statement has been finalized') || text.includes('database is not open');
}

/** resolvePathForRepo 的结果原样带进事件，false 就明说没规范化。 */
function pathInfo(resolution) {
  return {
    path: resolution.path,
    originalPath: resolution.originalPath,
    normalized: resolution.normalized,
    exists: resolution.exists,
  };
}

/** Windows 上目录名大小写不敏感，对账时按同一口径比。 */
function directoryKey(name, caseInsensitive) {
  return caseInsensitive ? String(name).toLowerCase() : String(name);
}

function newId() {
  return `wt-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

function newUndoId() {
  return `wtu-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

// 同一毫秒里连续打检查点也要有稳定先后；撤回栈按 created_at 排序，不能靠随机 id 猜顺序。
let lastUndoAt = 0;
function nextUndoTimestamp() {
  lastUndoAt = Math.max(Date.now(), lastUndoAt + 1);
  return lastUndoAt;
}

function formatTime(timestamp) {
  const date = new Date(timestamp);
  const pad = (value) => String(value).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

/** 合并时写下撤销截止；老登记没写截止就按合并时间加一天算。 */
function undoDeadlineOf(row) {
  return row.undoDeadline ?? (row.mergedAt === null ? null : row.mergedAt + DAY_MS);
}

/**
 * 过期判定用的截止：登记写了就照写；没写就按任务合并时间；再没有就按登记时间，都加一天。
 * 合并走任务中心那批老登记没写 mergedAt，得靠任务的合并时间才够得着撤销期。
 */
export function expireDeadlineOf(row, taskMerge) {
  const registered = undoDeadlineOf(row);
  if (registered !== null) {
    return registered;
  }
  if (isRecord(taskMerge) && Number.isFinite(taskMerge['at'])) {
    return taskMerge['at'] + DAY_MS;
  }
  return Number.isFinite(row.createdAt) ? row.createdAt + DAY_MS : null;
}

/**
 * 任务中心派活建的工作副本，登记的任务号前面带这一段（和派活插件 center-wiring 的 WORKTREE_PREFIX 一致），
 * 拿去和任务中心的任务号比之前先去掉；别的登记原样返回。
 */
export function centerTaskIdOf(taskId) {
  const value = typeof taskId === 'string' ? taskId : String(taskId ?? '');
  return value.startsWith(CENTER_TASK_PREFIX) ? value.slice(CENTER_TASK_PREFIX.length) : value;
}
const CENTER_TASK_PREFIX = 'center-';

/** 任务已通过或已作废的几种写法：英文状态键和界面叫法都认。 */
const FINISHED_TASK_STATUSES = new Set([
  'accepted',
  'cancelled',
  '已完成',
  '已取消',
  '通过',
  '作废',
]);

/**
 * 启动对账挑出要清的旧副本：任务已通过或已作废、还登记着副本、且分支没有主线之外的提交。
 * 已并回的交给 expireMergedWorktrees 按撤回窗口处理，这里不碰，免得刚合并就被清掉。
 * extraCommitsOf(row) 返回分支相对主线有没有新提交；抛错按“有”算，保守不清。
 */
export async function planStaleCopyCleanup(rows, tasks, extraCommitsOf) {
  const clean = [];
  const keep = [];
  if (!Array.isArray(rows) || !Array.isArray(tasks)) {
    return { clean, keep };
  }
  const taskById = new Map();
  for (const task of tasks) {
    if (isRecord(task) && typeof task['id'] === 'string') {
      taskById.set(centerTaskIdOf(task['id']), task);
    }
  }
  for (const row of rows) {
    if (!isRecord(row)) {
      continue;
    }
    const task = taskById.get(centerTaskIdOf(row.taskId));
    if (task === undefined || !FINISHED_TASK_STATUSES.has(task['status'])) {
      continue;
    }
    const taskMerge = isRecord(task['merge']) ? task['merge'] : null;
    const merged =
      row.status === 'merged' ||
      Number.isFinite(row.mergedAt) ||
      (taskMerge !== null && taskMerge['status'] === 'merged');
    if (merged) {
      continue;
    }
    let hasExtra;
    try {
      hasExtra = await extraCommitsOf(row);
    } catch {
      hasExtra = true;
    }
    if (hasExtra) {
      keep.push({ taskId: row.taskId, branch: row.branch });
    } else {
      clean.push(row);
    }
  }
  return { clean, keep };
}

/** 旧副本对账提醒：清掉的数量 + 留着的任务号和分支名。 */
export function formatStaleCopyNotice(kept, removedCount = 0) {
  const parts = [];
  if (removedCount > 0) {
    parts.push(`已清掉 ${removedCount} 个已通过或作废且分支没有主线之外提交的旧副本`);
  }
  if (kept.length > 0) {
    const list = kept.map((item) => `${item.taskId}（${item.branch}）`).join('、');
    parts.push(`以下旧副本分支里还有主线之外的提交，没清，请决定怎么处理：${list}`);
  }
  return parts.join('；');
}

function mergeNotice(fileCount, deadline) {
  return `已将 ${fileCount} 个文件的改动并回原项目。撤回截止 ${formatTime(deadline)}，如果在此之前原项目有新的版本记录，就无法撤回。`;
}

/**
 * 落盘后写撤回状态：写失败先重试两次，两次重试仍失败就返回 null，让调用方提醒文件已回退但记录没改过来。
 * 不引入新的状态值：成功仍是 undone，失败只是没写成。
 */
export function markUndoneWithRetry(store, id, undoneAt = Date.now()) {
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      const updated = store.updateUndo(id, { state: 'undone', reason: '已撤回', undoneAt });
      if (updated !== null && updated !== undefined) {
        return updated;
      }
    } catch {
      // 写状态失败，继续下一次重试；文件已经落盘，不能把失败当成功。
    }
  }
  return null;
}

/** 每次装载的启动对账（后台跑）；按 ctx 记，单测用 whenStartupReconciled 等它跑完。 */
const startupReconcileByCtx = new WeakMap();

/** 等这次装载的后台启动对账跑完；没装载过或已跑完都立即返回，从不抛错。 */
export function whenStartupReconciled(ctx) {
  return startupReconcileByCtx.get(ctx) ?? Promise.resolve();
}

export default async function apply(ctx, resources) {
  const store = ctx['worktrees:store'];
  if (
    store === undefined ||
    typeof store.list !== 'function' ||
    typeof store.updateMerge !== 'function' ||
    typeof store.insertUndo !== 'function' ||
    typeof store.listUndo !== 'function' ||
    typeof store.countUndo !== 'function' ||
    typeof store.getUndo !== 'function' ||
    typeof store.updateUndo !== 'function' ||
    typeof store.markUndoByWorktree !== 'function' ||
    typeof store.markUndoneByWorktreeSince !== 'function'
  ) {
    throw new Error('工作副本功能缺少撤回记录服务，暂时不可用，请重启风试试');
  }

  // 基座把受控执行和作用域文件接口都放在入口参数里；缺一个就不加载插件。
  let scopedFs = null;
  try {
    scopedFs = typeof ctx?.fs === 'function' ? ctx.fs() : null;
  } catch {
    scopedFs = null;
  }
  const exec = resources?.exec;
  const hasControlledDeps =
    exec !== null &&
    typeof exec?.run === 'function' &&
    scopedFs !== null &&
    typeof scopedFs.exists === 'function' &&
    typeof scopedFs.mkdir === 'function' &&
    typeof scopedFs.remove === 'function' &&
    typeof scopedFs.linkDirectory === 'function';
  if (!hasControlledDeps) {
    throw new Error('工作副本功能缺少所需的运行与文件读写权限，暂时不可用');
  }
  // 锁重试口径不在这里定：启动对账用 withGitLockRetry 圈成撞锁即放弃，用户操作保留默认长重试。
  configureGitDeps({ exec, fs: scopedFs, timer: resources?.timer ?? null });
  const deps = { exec, fs: scopedFs, timer: resources?.timer ?? null };
  configurePathDeps(deps);
  configureStateDeps({ exists: scopedFs.exists });

  const pathExists = async (path) => {
    try {
      return await scopedFs.exists(path);
    } catch {
      return false;
    }
  };

  let disposed = false;
  /** 插件卸载瞬间由 approvals 清理函数同步结掉待审批撤回时，放行这一条最终拒绝提醒。 */
  let settlingOnDispose = false;
  const pendingDisclosures = new Map();
  const pendingUndoApprovals = new Map();
  /** 撤回记录/恢复点条目编号 → 当前在等的审批卡编号；有结果（批、拒、超时、卸载）就删，发状态时给对应条目带上。 */
  const pendingEntryApprovals = new Map();
  const pendingActionApprovals = new Map();
  const undoApprovalTimeoutMs = durationFromResources(
    resources,
    'undoApprovalTimeoutMs',
    UNDO_APPROVAL_TIMEOUT_MS,
  );

  ctx.effect(() => {
    const stopState = ctx.on(APPROVAL_STATE_EVENT, (payload) => {
      const record = isRecord(payload) ? payload : {};
      const view = isRecord(record['state']) ? record['state'] : {};
      const queue = Array.isArray(view['queue']) ? view['queue'] : [];
      for (const item of queue) {
        if (!isRecord(item)) continue;
        const approvalId = str(item['approvalId'], str(item['id']));
        if (approvalId === '') continue;
        const source = str(item['source']);
        if (source !== '' && source !== 'member') continue;
        const status = str(item['status']);
        if (status !== '' && status !== 'pending') {
          pendingActionApprovals.delete(approvalId);
          continue;
        }
        pendingActionApprovals.set(approvalId, {
          workCopy: str(item['workCopy']),
          title: str(item['title']),
          command: str(item['command']),
          reversible: item['reversible'] !== false,
          toolKind: str(item['toolKind']),
          memberId: str(item['memberId']),
        });
      }
    });
    const stop = ctx.on(APPROVAL_DECISION_EVENT, async (payload) => {
      const record = isRecord(payload) ? payload : {};
      const approvalId = str(record['approvalId']);
      const decision = { allowed: record['allowed'] === true, reason: str(record['reason']) };
      const action = pendingActionApprovals.get(approvalId);
      pendingActionApprovals.delete(approvalId);
      const disclosure = pendingDisclosures.get(approvalId);
      if (disclosure !== undefined) {
        pendingDisclosures.delete(approvalId);
        disclosure(decision);
        return;
      }
      const undo = pendingUndoApprovals.get(approvalId);
      if (undo !== undefined) {
        pendingUndoApprovals.delete(approvalId);
        undo(decision);
        return;
      }
      if (action !== undefined && decision.allowed) {
        try {
          await enqueueCommand(() => applyApprovedAction(action));
        } catch (error) {
          emitState('approval', [messageOf(error)]);
        }
      }
    });
    // 审批插件卸载或热加载时，在等的撤回立即按不批结掉并提醒，别让界面一直转圈。
    const stopPluginUnloaded = ctx.on(PLUGIN_UNLOADED_EVENT, (event) => {
      const payload = isRecord(event) ? event : {};
      if (str(payload['pluginId']) === APPROVALS_PLUGIN_ID) {
        settleUndoApprovalsOnApprovalUnload();
      }
    });
    // 卸载时把等审批的 promise 和待处理卡都收掉：不留悬挂等待，也不留监听。
    return () => {
      stop();
      stopState();
      stopPluginUnloaded();
      for (const resolve of pendingDisclosures.values()) {
        resolve({ allowed: false, reason: '插件已卸载' });
      }
      pendingDisclosures.clear();
      // 卸载前先结掉仍在等审批的撤回（同步发出最终拒绝提醒，若库已关则由 emitState 静默兜住），
      // 再置 disposed = true，防止后续在途微任务或异步回调再触碰已关闭的 store。
      settlingOnDispose = true;
      try {
        for (const settle of [...pendingUndoApprovals.values()]) {
          settle(
            { allowed: false, reason: '插件已卸载', unloaded: true },
            '没能撤回：审批没通过，文件保持原样',
          );
        }
      } finally {
        settlingOnDispose = false;
        disposed = true;
      }
      pendingUndoApprovals.clear();
      pendingActionApprovals.clear();
    };
  }, 'worktrees:approvals');

  /**
   * 回状态时捎带的登记列表只是附带信息；表读不出来就给空列表，
   * 否则连「对账跳过」这类提示都发不出去（emitState 会先把整个启动带崩）。
   */
  const rowsForState = () => {
    try {
      const rows = store.list();
      return Array.isArray(rows) ? rows : [];
    } catch {
      return [];
    }
  };

  const emitState = (
    op,
    errors = [],
    merge = null,
    pathResolution = null,
    notice = '',
    undoPreview = null,
    checkpointBefore = null,
    checkpointForMessage = null,
    undoPage = null,
    undoResult = null,
    undoDetail = null,
    checkpointPage = null,
  ) => {
    if (disposed && !settlingOnDispose) {
      return;
    }
    const undoOffset = undoPage === null ? 0 : undoPage.offset;
    const checkpointOffset = checkpointPage === null ? 0 : checkpointPage.offset;
    let undoEntries;
    let undoTotal;
    let checkpointEntries;
    let checkpointTotal;
    let firstOfTaskIds;
    try {
      // 恢复点借同一张 undo 表存，但不算写入记录：排除后再分页，
      // 界面按已显示条数当 offset 翻页才对得上，总数也才和「还有 N 条」一致。
      undoEntries = store.listUndo(undefined, {
        limit: UNDO_PAGE_SIZE,
        offset: undoOffset,
        excludeRelativePath: CHECKPOINT_RECORD_MARKER,
      });
      // 总数单独查：这一页只有 UNDO_PAGE_SIZE 条，界面据此写「还有 N 条」。
      undoTotal = store.countUndo(undefined, { excludeRelativePath: CHECKPOINT_RECORD_MARKER });
      // 恢复点借同一张 undo 表存：按哨兵只取恢复点自己分页，写入记录再多也挤不掉。
      // 回到恢复点、预览恢复点那条路仍按 id 直接找记录，不受这里翻页影响。
      checkpointEntries = store.listUndo(undefined, {
        limit: UNDO_PAGE_SIZE,
        offset: checkpointOffset,
        relativePath: CHECKPOINT_RECORD_MARKER,
      });
      // 总数按哨兵单独数；「是不是这件任务最早一条」在全部恢复点里算（SQL 聚合，不整表读进来）。
      checkpointTotal = store.countUndo(undefined, { relativePath: CHECKPOINT_RECORD_MARKER });
      // 简化的 store 未必有这个口：拿不到就把每条都当「不是最早」，不挡状态发布。
      firstOfTaskIds = new Set(
        typeof store.listCheckpointFirstIds === 'function'
          ? store.listCheckpointFirstIds(CHECKPOINT_RECORD_MARKER)
          : [],
      );
    } catch (error) {
      if (disposed || settlingOnDispose || isStoreClosedError(error)) {
        return;
      }
      throw error;
    }
    // 等撤回批准期间，给在等的记录/恢复点条目标上当前审批卡编号；有结果就删，这条就不再带。
    const attachPendingApproval = (item) => {
      if (item === null || item === undefined) {
        return item;
      }
      const pending = pendingEntryApprovals.get(item.id);
      return pending === undefined ? item : { ...item, pendingApprovalId: pending };
    };
    // undoResult 跟 notice 一样只随这一次状态发一次，不存库；resultId 每个结果一个新值。
    const undoResultOut =
      undoResult === null
        ? null
        : {
            resultId:
              typeof undoResult['resultId'] === 'string' ? undoResult['resultId'] : newUndoId(),
            kind: undoResult['kind'],
            entryId: undoResult['entryId'],
            relativePath: undoResult['relativePath'],
            reason: undoResult['reason'],
          };
    ctx.emit(WORKTREES_STATE_EVENT, {
      type: WORKTREES_STATE_EVENT,
      pluginId: PLUGIN_ID,
      state: {
        rows: rowsForState(),
        op,
        errors: [...errors],
        ...(merge === null ? {} : { merge }),
        ...(pathResolution === null ? {} : { pathResolution }),
        undoHistory: undoEntries.map(toUndoItem).map(attachPendingApproval),
        checkpoints: checkpointEntries
          .map((entry) => {
            const item = toCheckpointItem(entry);
            return item === null ? null : { ...item, firstOfTask: firstOfTaskIds.has(item.id) };
          })
          .map(attachPendingApproval)
          .filter((item) => item !== null),
        undoTotal,
        undoOffset,
        checkpointTotal,
        checkpointOffset,
        ...(undoPreview === null ? {} : { undoPreview }),
        ...(checkpointBefore === null ? {} : { checkpointBefore }),
        ...(checkpointForMessage === null ? {} : { checkpointForMessage }),
        ...(notice === '' ? {} : { notice }),
        ...(undoResultOut === null ? {} : { undoResult: undoResultOut }),
        ...(undoDetail === null ? {} : { undoDetail }),
      },
    });
  };

  /**
   * 等撤回审批：超时按不批结掉并提醒；审批、超时、卸载谁先到算谁，resolve 幂等。
   * 超时和卸载各发一条提醒，普通拒绝的提醒留给调用方的「审批没通过」分支。
   */
  const waitUndoApproval = (approvalId, noticeOp, pendingEntryId, denyEntry, denyRelativePath) =>
    new Promise((resolveDecision) => {
      let settled = false;
      let timer = null;
      const settle = (decision, notice) => {
        if (settled) return;
        settled = true;
        if (timer !== null) timer.dispose();
        pendingUndoApprovals.delete(approvalId);
        if (pendingEntryId !== undefined) pendingEntryApprovals.delete(pendingEntryId);
        resolveDecision(decision);
        if (notice !== undefined && notice !== '') {
          emitState(
            noticeOp,
            [],
            null,
            null,
            notice,
            null,
            null,
            null,
            null,
            denyEntry === undefined
              ? null
              : {
                  kind: 'denied',
                  entryId: denyEntry,
                  relativePath: denyRelativePath,
                  reason: decision.reason,
                },
          );
        }
      };
      pendingUndoApprovals.set(approvalId, settle);
      const setTimeoutFn = resources?.timer?.setTimeout;
      if (undoApprovalTimeoutMs > 0 && typeof setTimeoutFn === 'function') {
        timer = setTimeoutFn.call(
          resources.timer,
          () => {
            settle(
              { allowed: false, reason: UNDO_APPROVAL_TIMEOUT_REASON, timedOut: true },
              UNDO_APPROVAL_TIMEOUT_REASON,
            );
          },
          undoApprovalTimeoutMs,
        );
      }
    });

  /** 审批插件卸载或热加载：把在等的撤回全部按不批结掉并提醒。 */
  const settleUndoApprovalsOnApprovalUnload = () => {
    for (const settle of [...pendingUndoApprovals.values()]) {
      settle(
        { allowed: false, reason: UNDO_APPROVAL_UNLOAD_REASON, unloaded: true },
        UNDO_APPROVAL_UNLOAD_REASON,
      );
    }
  };

  const emitPath = (event) => {
    ctx.emit(WORKTREES_PATH_EVENT, {
      type: WORKTREES_PATH_EVENT,
      pluginId: PLUGIN_ID,
      ...event,
      at: Date.now(),
    });
  };

  const audit = (taskId, approvalId, kind, payload) => {
    ctx.emit(AUDIT_ENTRY_EVENT, {
      type: AUDIT_ENTRY_EVENT,
      pluginId: PLUGIN_ID,
      taskId,
      approvalId,
      kind,
      actor: PLUGIN_ID,
      payload,
      at: Date.now(),
    });
  };

  const auditBlocked = (taskId, path, normalizedPath, reason) => {
    audit(taskId, `worktree-blocked-${taskId}`, 'worktree_blocked', {
      taskId,
      path,
      normalizedPath,
      reason,
    });
  };

  /** 护主仓依赖要读原项目（只读）和改副本里的链接：作用域在插件数据目录之外再放行原项目只读。 */
  const guardFsFor = (repoPath) => {
    try {
      return ctx.fs({ readonlyAllow: [repoPath] });
    } catch {
      return scopedFs;
    }
  };

  const taskCenterService = () => {
    try {
      const reflect = ctx['reflect'];
      const center =
        isRecord(reflect) && typeof reflect['get'] === 'function'
          ? reflect['get'](TASK_CENTER_SERVICE)
          : ctx[TASK_CENTER_SERVICE];
      return isRecord(center) ? center : null;
    } catch {
      return null;
    }
  };

  /**
   * 主仓依赖链接被改回来了：记审计、在任务上留一条提醒、发一条状态提示（就是这件事的日志）。
   * 任务中心不在或任务对不上就只发提示，不影响收副本、删副本本身。
   */
  const reportDependencyRepair = (row, repaired, failed = []) => {
    const lines = [formatRepairNotice(repaired), ...failed.map((item) => item.reason)].filter(
      (text) => text !== '',
    );
    if (lines.length === 0) {
      return;
    }
    const text = lines.join('；');
    audit(row.taskId, `worktree-deps-${row.id}`, 'worktree_deps_repaired', {
      repaired: repaired.map((item) => item.name),
      failed: failed.map((item) => item.reason),
    });
    const center = taskCenterService();
    if (center !== null && typeof center['note'] === 'function') {
      try {
        center['note'](
          { role: 'program' },
          { taskId: centerTaskIdOf(row.taskId), kind: 'worktree_deps_repaired', text },
          `worktree-deps-${row.id}-${Date.now()}`,
        );
      } catch {
        // 任务中心记不上不挡收尾，提示照发。
      }
    }
    emitState('dependencies', [], null, null, `${row.taskId}：${text}`);
  };

  /** 收副本（并回）后查一遍主仓依赖：解析进副本的改回主仓同名路径，改不回的报出来，不挡并回。 */
  const guardMainDependencies = async (row) => {
    const fs = guardFsFor(row.repoPath);
    const fsPath = join(resources.dataDir, '工作副本', taskDirectory(row.taskId));
    try {
      let directories = [''];
      try {
        directories = await workspaceDirectories(row.repoPath);
      } catch {
        // 包清单读不出来就只查根目录。
      }
      const hijacked = await findHijackedDependencyLinks({
        fs,
        repoPath: row.repoPath,
        worktreePath: fsPath,
        directories,
      });
      if (hijacked.length === 0) {
        return;
      }
      const repair = await repairHijackedDependencyLinks({
        fs,
        repoPath: row.repoPath,
        worktreePath: fsPath,
        hijacked,
      });
      reportDependencyRepair(row, repair.repaired, repair.failed);
    } catch (error) {
      emitState('dependencies', [`${row.taskId}：查原项目依赖链接失败：${messageOf(error)}`]);
    }
  };

  /** 读写副本里的文件用运行时白名单，路径已由 checkWritePath 判在副本内。 */
  const worktreeFs = (row) => ctx.fs({ allow: [row.worktreePath] });
  const readCurrentText = async (row, path) => {
    try {
      const fs = worktreeFs(row);
      if (!(await fs.exists(path))) return null;
      return await fs.readText(path);
    } catch {
      return null;
    }
  };

  const findRecord = (payload) => {
    const id = str(payload['id']);
    const taskId = str(payload['taskId']);
    if (id !== '') {
      return store.getById(id);
    }
    return taskId === '' ? null : store.getByTask(taskId);
  };

  /**
   * 这件任务派活时登记的对话号（t1589 存进任务中心的 sourceConversationId）；
   * 查不到就空串，不报错。审批用的 APPROVAL_SESSION 是审批会话名，不是对话号，不能拿它充。
   * 对话号登记后不变，取到一次就记住，免得每次写文件都重算一遍任务中心视图。
   */
  const readConversationId = (taskId) => {
    try {
      const reflect = ctx['reflect'];
      const center =
        isRecord(reflect) && typeof reflect['get'] === 'function'
          ? reflect['get'](TASK_CENTER_SERVICE)
          : ctx[TASK_CENTER_SERVICE];
      const view =
        isRecord(center) && typeof center['view'] === 'function' ? center['view']() : null;
      const tasks = Array.isArray(view?.tasks) ? view.tasks : [];
      const task = tasks.find(
        (item) => isRecord(item) && centerTaskIdOf(item['id']) === centerTaskIdOf(taskId),
      );
      return isRecord(task) ? str(task['sourceConversationId']) : '';
    } catch {
      return '';
    }
  };
  const conversationByTask = new Map();
  const conversationIdOf = (taskId) => {
    if (taskId === '') return '';
    const cached = conversationByTask.get(taskId);
    if (cached !== undefined) return cached;
    const id = readConversationId(taskId);
    if (id !== '') conversationByTask.set(taskId, id);
    return id;
  };

  /** 开工和受控工具调用前共用：tree 对象进 git，元数据借现有 undo 表持久化。 */
  const createCheckpointRecord = async (row, payload = {}) => {
    const tree = await snapshotWorktree(row.worktreePath);
    const tool = str(payload['tool'], 'controlled-tool');
    const label = str(payload['label'], `${tool} 调用前恢复点`);
    const memberId = str(payload['memberId'], row.memberId);
    const messageId = str(payload['messageId']);
    const createdAt = nextUndoTimestamp();
    const id = newUndoId();
    store.insertUndo({
      id,
      worktreeId: row.id,
      taskId: row.taskId,
      conversationId: conversationIdOf(row.taskId),
      memberId,
      path: row.worktreePath,
      relativePath: CHECKPOINT_RECORD_MARKER,
      kind: 'overwrite',
      risk: 'danger',
      state: 'available',
      reason: '',
      beforeText: JSON.stringify({
        tree,
        tool,
        label,
        ...(messageId === '' ? {} : { messageId }),
      }),
      afterText: tree,
      beforeHash: null,
      afterHash: sha256(tree),
      createdAt,
      deadline: createdAt + UNDO_WINDOW_MS,
      undoneAt: null,
    });
    return id;
  };

  /** 推送、发消息、越界写等没有副本快照的动作：只登记，绝不给撤销按钮。 */
  const recordNonUndoableRecord = (row, payload = {}) => {
    const label = str(payload['label'], '不可撤回动作');
    const reason = str(payload['reason'], '无法撤回：这次操作没有留下可退回的恢复点');
    const tool = str(payload['tool'], 'external');
    const paths = stringArray(payload['paths']);
    const relativePath = str(payload['relativePath'], paths[0] ?? '');
    const createdAt = nextUndoTimestamp();
    const id = newUndoId();
    store.insertUndo({
      id,
      worktreeId: row.id,
      taskId: row.taskId,
      conversationId: conversationIdOf(row.taskId),
      memberId: str(payload['memberId'], row.memberId),
      path: paths[0] ?? row.worktreePath,
      relativePath: NON_UNDOABLE_RECORD_MARKER,
      kind: 'overwrite',
      risk: 'danger',
      state: 'stale',
      reason,
      beforeText: JSON.stringify({ label, tool, relativePath, paths }),
      afterText: '',
      beforeHash: null,
      afterHash: sha256(''),
      createdAt,
      deadline: createdAt + UNDO_WINDOW_MS,
      undoneAt: null,
    });
    return id;
  };

  const applyApprovedAction = async (card) => {
    if (card.workCopy === '') return;
    const normalizedWorkCopy = normalizePath(card.workCopy, process.cwd(), true);
    const row = store
      .list()
      .find((item) => normalizePath(item.worktreePath, process.cwd(), true) === normalizedWorkCopy);
    if (row === undefined) return;
    const detail = card.title === '' ? card.command.slice(0, 30) : card.title;
    const label = `审批通过前：${detail}`;
    await createCheckpointRecord(row, {
      label,
      tool: card.toolKind,
      memberId: card.memberId,
    });
    if (!card.reversible) {
      recordNonUndoableRecord(row, {
        label,
        tool: card.toolKind,
        memberId: card.memberId,
      });
    }
    emitState('approval');
  };

  /**
   * 「这句之前」要回到的恢复点：这个副本的登记里 createdAt 不晚于 at 的最新一条。
   * 过期、已撤回过、副本已并回或放弃都不算能用，直接跳过，继续往前找。
   */
  const findCheckpointRecord = (row, at) => {
    let found = null;
    for (const entry of store.listUndo(row.id)) {
      if (!isCheckpointRecord(entry)) continue;
      if (entry.createdAt > at) continue;
      if (found !== null && entry.createdAt <= found.createdAt) continue;
      const checkpoint = toCheckpointItem(entry);
      if (checkpointProblem(entry, row, checkpoint) !== '') continue;
      found = checkpoint;
    }
    return found;
  };

  /** 找不到可用恢复点时回一句大白话，说清是没打过、撤回过、副本没了还是过期。 */
  const checkpointReasonBefore = (row, at) => {
    const candidates = store
      .listUndo(row.id)
      .filter((entry) => isCheckpointRecord(entry) && entry.createdAt <= at);
    if (candidates.length === 0) {
      return '这句之前没有打过恢复点';
    }
    const newest = candidates.reduce((best, entry) =>
      entry.createdAt > best.createdAt ? entry : best,
    );
    if (row.status !== 'active') {
      return '这个工作副本已经并回或放弃，之前的恢复点不能再用';
    }
    if (newest.state === 'undone') {
      return '这句之前的恢复点已经撤回过，不能再用';
    }
    if (Date.now() >= newest.deadline) {
      return '恢复点超过 24 小时已经失效';
    }
    return '这句之前的恢复点已经不能用了';
  };

  /** 恢复点记录里钉住的那句话；早先打的点没记，回空串，按 messageId 就找不到它。 */
  const checkpointMessageId = (entry) => {
    if (entry.relativePath !== CHECKPOINT_RECORD_MARKER || typeof entry.beforeText !== 'string') {
      return '';
    }
    try {
      const meta = JSON.parse(entry.beforeText);
      return isRecord(meta) ? str(meta['messageId']) : '';
    } catch {
      return '';
    }
  };

  /** 这次找哪几个副本的记录：给了一个副本就只取它的，什么都没给就取所有副本的。 */
  const checkpointEntriesForRows = (rows) => {
    if (rows.length === 1) {
      return store.listUndo(rows[0].id);
    }
    const ids = new Set(rows.map((row) => row.id));
    return store.listUndo().filter((entry) => ids.has(entry.worktreeId));
  };

  /**
   * 「发这句话之前」钉住的恢复点：这些副本里 messageId 相同、而且还能用的那条。
   * 同一句打过好几个点时取最新的一个。
   */
  const findCheckpointRecordByMessage = (rows, messageId) => {
    if (messageId === '') return null;
    const rowById = new Map(rows.map((row) => [row.id, row]));
    let found = null;
    for (const entry of checkpointEntriesForRows(rows)) {
      if (!isCheckpointRecord(entry)) continue;
      if (checkpointMessageId(entry) !== messageId) continue;
      if (found !== null && entry.createdAt <= found.createdAt) continue;
      const row = rowById.get(entry.worktreeId);
      if (row === undefined) continue;
      const checkpoint = toCheckpointItem(entry);
      if (checkpointProblem(entry, row, checkpoint) !== '') continue;
      found = checkpoint;
    }
    return found;
  };

  /**
   * 按 messageId 找不到时回一句原因，只有四种说法：这句之前没打过点、用过了、
   * 超过 24 小时、副本已经并回或放弃。只写原因本身，派活接「没能退回文件：」、
   * 界面接「，文件退不了」由两边各自加，不在这里拼。
   */
  const checkpointReasonForMessage = (rows, messageId) => {
    const candidates =
      messageId === ''
        ? []
        : checkpointEntriesForRows(rows).filter(
            (entry) => isCheckpointRecord(entry) && checkpointMessageId(entry) === messageId,
          );
    if (candidates.length === 0) {
      return '这句之前没有恢复点';
    }
    const newest = candidates.reduce((best, entry) =>
      entry.createdAt > best.createdAt ? entry : best,
    );
    const row = rows.find((item) => item.id === newest.worktreeId) ?? null;
    if (row === null || row.status !== 'active') {
      return '这个工作副本已经并回或放弃';
    }
    if (newest.state === 'undone') {
      return '这个恢复点已经用过';
    }
    if (Date.now() >= newest.deadline) {
      return '恢复点已超过 24 小时';
    }
    // checkpointProblem 里还剩元数据损坏这类，归到「用过」这一句，不给规格外的第五种说法。
    return '这个恢复点已经用过';
  };

  /** 按 worktreeId 或副本目录找这个副本；两样都没给或都对不上就回 null。 */
  const resolveRowFromPayload = (payload) => {
    const worktreeId = str(payload['worktreeId']);
    if (worktreeId !== '') {
      return store.getById(worktreeId);
    }
    const cwd = str(payload['cwd']);
    if (cwd === '') {
      return null;
    }
    const normalizedCwd = normalizePath(cwd, process.cwd(), true);
    return (
      store
        .list()
        .find((item) => normalizePath(item.worktreePath, process.cwd(), true) === normalizedCwd) ??
      null
    );
  };

  const checkpointProblem = (entry, row, checkpoint, now = Date.now()) => {
    if (entry.state !== 'available') {
      return entry.reason || '这个恢复点已经失效';
    }
    if (row.status !== 'active') {
      return '这个工作副本已生效或已放弃，不能从这里撤回';
    }
    if (now >= entry.deadline) {
      return '已过撤回窗口，请从版本历史另找路';
    }
    if (checkpoint === null) {
      return '恢复点元数据损坏，没法撤回';
    }
    return '';
  };

  const buildCheckpointPreview = async (entry, row) => {
    const checkpoint = toCheckpointItem(entry);
    const problem = checkpointProblem(entry, row, checkpoint);
    if (problem !== '') {
      throw new Error(problem);
    }
    if (await worktreeHasConflicts(row.worktreePath)) {
      throw new Error('这个工作副本里有改动重叠还没处理，暂时没法撤回');
    }
    if (!(await gitTreeExists(row.worktreePath, checkpoint.tree))) {
      throw new Error('这个恢复点对应的历史记录已经不在了，无法撤回');
    }
    const currentTree = await snapshotWorktree(row.worktreePath);
    const files = await diffWorktreeTrees(row.worktreePath, checkpoint.tree, currentTree);
    const irreversible = store
      .listUndo(row.id)
      .find((item) => isNonUndoableRecord(item) && item.createdAt > entry.createdAt);
    const blocked = irreversible !== undefined;
    return {
      checkpointId: entry.id,
      taskId: entry.taskId,
      memberId: entry.memberId,
      label: checkpoint.label,
      files,
      paths: files.map((file) => join(row.worktreePath, file)),
      requiresApproval: true,
      blocked,
      reason: blocked ? irreversible.reason : '',
      expectedCurrentTree: currentTree,
      createdAt: entry.createdAt,
    };
  };

  const undoCheckpointRecord = async (payload) => {
    const id = str(payload['id']);
    const entry = id === '' ? null : store.getUndo(id);
    if (entry === null || !isCheckpointRecord(entry)) {
      emitState('undoCheckpoint', ['找不到这条恢复点']);
      return;
    }
    const row = store.getById(entry.worktreeId);
    if (row === null) {
      emitState('undoCheckpoint', ['工作副本已删除，这个恢复点没法撤回']);
      return;
    }
    const expectedCurrentTree = str(payload['expectedCurrentTree']);
    if (expectedCurrentTree === '') {
      emitState('undoCheckpoint', ['没有预览时的版本记录，先点「预览回到这里」再撤回']);
      return;
    }
    let preview;
    try {
      preview = await buildCheckpointPreview(entry, row);
    } catch (error) {
      emitState('undoCheckpoint', [messageOf(error)]);
      return;
    }
    if (disposed) {
      return;
    }
    if (preview.blocked) {
      emitState('undoCheckpoint', [preview.reason]);
      return;
    }
    if (preview.expectedCurrentTree !== expectedCurrentTree) {
      emitState('undoCheckpoint', ['文件后来又被改过，撤回会盖掉新改动，这次没撤回']);
      return;
    }
    const checkpoint = toCheckpointItem(entry);
    const approvalId = `wt-checkpoint-${entry.id}-${newUndoId()}`;
    pendingEntryApprovals.set(entry.id, approvalId);
    // 等批准期间刷一次状态，恢复点条目这才会带上 pendingApprovalId；有结果后各分支的状态就不再带。
    emitState('undoApprovalPending', [], null, null, '', null, null, null, null, null);
    ctx.emit(APPROVAL_COMMAND_EVENT, {
      type: APPROVAL_COMMAND_EVENT,
      pluginId: PLUGIN_ID,
      op: 'enqueue',
      sessionId: APPROVAL_SESSION,
      taskId: entry.taskId,
      approvalId,
      card: buildCheckpointApprovalCard(checkpoint, row, approvalId, preview.paths),
    });
    const decision = await waitUndoApproval(approvalId, 'undoCheckpoint', entry.id);
    pendingEntryApprovals.delete(entry.id);
    if (!decision.allowed) {
      audit(entry.taskId, approvalId, 'path', {
        action: 'worktree_checkpoint_undo_denied',
        entryId: entry.id,
        reason: decision.reason,
      });
      // 超时和卸载已由 settle 发过提醒，这里只补普通拒绝的提醒。
      if (decision.timedOut !== true && decision.unloaded !== true) {
        emitState('undoCheckpoint', [], null, null, '没能撤回：审批没通过，文件保持原样');
      }
      return;
    }
    try {
      const checked = await buildCheckpointPreview(entry, row);
      if (disposed) {
        return;
      }
      if (checked.blocked) {
        emitState('undoCheckpoint', [checked.reason]);
        return;
      }
      if (checked.expectedCurrentTree !== expectedCurrentTree) {
        emitState('undoCheckpoint', ['文件后来又被改过，撤回会盖掉新改动，这次没撤回']);
        return;
      }
      await restoreWorktreeCheckpoint(row.worktreePath, checkpoint.tree);
    } catch (error) {
      emitState('undoCheckpoint', [messageOf(error)]);
      return;
    }
    if (disposed) {
      return;
    }
    const undoneAt = Date.now();
    let markedOk = true;
    try {
      // 一条语句批量标记，避免逐条 updateUndo 中途失败留下半截状态。
      store.markUndoneByWorktreeSince(row.id, entry.createdAt, {
        state: 'undone',
        reason: `已回到恢复点：${checkpoint.label}`,
        undoneAt,
      });
    } catch {
      markedOk = false;
    }
    audit(entry.taskId, approvalId, 'path', {
      action: 'worktree_checkpoint_undo',
      entryId: entry.id,
      tree: checkpoint.tree,
      files: preview.files,
    });
    if (!markedOk) {
      emitState('undoCheckpoint', [], null, null, '部分文件可能已回退，请重试');
      return;
    }
    emitState(
      'undoCheckpoint',
      [],
      null,
      null,
      `已回到恢复点：${checkpoint.label}，共撤回 ${preview.files.length} 个文件`,
    );
  };

  const idleRoot = join(resources.dataDir, IDLE_DIRECTORY);

  /** 能不能用空闲副本：要能列目录、读 .git 文件找源仓库。 */
  const idlePoolUsable = () =>
    typeof scopedFs.list === 'function' && typeof scopedFs.readText === 'function';

  /**
   * 给新任务挪一份同仓库的空闲副本过来；挪成了回 true。挪过来后建分支失败的，
   * 那个目录按删副本处理掉，回 false 让调用方照常新检出。
   */
  const reuseIdleWorktree = async ({ repoPath, worktreePath, branch, baseRef }) => {
    if (!idlePoolUsable() || !(await pathExists(idleRoot))) return false;
    try {
      await scopedFs.mkdir(dirname(worktreePath), { recursive: true });
      const taken = await takeIdleWorktree({
        repoPath,
        worktreePath: (await resolvePathForRepo(worktreePath)).path,
        branch,
        baseRef,
        idleRoot,
        list: (dir) => scopedFs.list(dir),
        sourceRepoOf: (dir) => sourceRepoOfWorktree(dir),
        runGit: (args, options) => runGit(args, options),
      });
      return taken !== null;
    } catch {
      await removeWorktree({
        repoPath,
        worktreePath,
        fsPath: worktreePath,
        branch,
        guardFs: guardFsFor(repoPath),
      }).catch(() => undefined);
      return false;
    }
  };

  /**
   * 撤回期过了的副本先试着洗干净留作空闲（不删），成了回 true；主仓依赖链接被改指向它、
   * 或哪一步不成，回 false，调用方照老办法整份删掉。
   */
  const parkExpiredWorktree = async (row) => {
    if (!idlePoolUsable()) return false;
    try {
      let directories = [''];
      try {
        directories = await workspaceDirectories(row.repoPath);
      } catch {
        // 包清单读不出来就只查根目录。
      }
      const hijacked = await findHijackedDependencyLinks({
        fs: guardFsFor(row.repoPath),
        repoPath: row.repoPath,
        worktreePath: row.worktreePath,
        directories,
      });
      if (hijacked.length > 0) return false;
      await scopedFs.mkdir(idleRoot, { recursive: true });
      await parkWorktree({
        row,
        idleRoot: (await resolvePathForRepo(idleRoot)).path,
        runGit: (args, options) => runGit(args, options),
      });
    } catch {
      return false;
    }
    // 已并回、撤回期也过了：原来的 pa/ 分支删了不丢东西；删不掉只记一笔，副本照样留作空闲。
    const branchError = await removeGoneWorktreeBranch(row);
    if (branchError !== null) {
      audit(row.taskId, `worktree-park-${row.id}`, 'worktree_park_branch_failed', {
        reasons: [branchError],
      });
    }
    return true;
  };

  /** 空闲副本超了上限：收掉最旧的（照删副本的老流程，先护住主仓依赖）。 */
  const trimIdleWorktrees = async () => {
    const errors = [];
    if (!idlePoolUsable() || !(await pathExists(idleRoot))) return errors;
    let names;
    try {
      names = await scopedFs.list(idleRoot);
    } catch (error) {
      return [`空闲工作副本目录读不出来：${messageOf(error)}`];
    }
    for (const name of overCap(names, IDLE_CAP)) {
      const directory = join(idleRoot, name);
      try {
        const repoPath = await sourceRepoOfWorktree(directory);
        if (repoPath === null) {
          await scopedFs.remove(directory);
          continue;
        }
        const result = await removeWorktree({
          repoPath,
          worktreePath: directory,
          fsPath: directory,
          branch: '',
          guardFs: guardFsFor(repoPath),
        });
        for (const error of result.errors) {
          errors.push(`空闲工作副本 ${name} 收不掉，下次再试：${formatErrors([error])}`);
        }
      } catch (error) {
        errors.push(`空闲工作副本 ${name} 收不掉，下次再试：${messageOf(error)}`);
      }
    }
    return errors;
  };

  const createRecord = async (payload) => {
    const taskId = str(payload['taskId']);
    const repoPath = str(payload['repoPath']);
    if (taskId === '' || repoPath === '') {
      throw new Error('新建工作副本需要指定对应的任务和文件夹位置');
    }
    const existing = store.getByTask(taskId);
    if (existing !== null) {
      return existing;
    }
    const memberId = str(payload['memberId'], 'unknown');
    const allowedPaths = stringArray(payload['allowedPaths']);
    // 用户给的 repoPath 可能在插件作用域外，也可能带 8.3 短名；先解成长路径再存。
    const repoResolution = await resolvePathForRepo(repoPath);
    const resolvedRepoPath = repoResolution.path;
    const baseRef = str(payload['baseRef']) || (await gitHead(resolvedRepoPath));
    const usedBranches = [
      ...store.list().map((record) => record.branch),
      ...(await listBranches(resolvedRepoPath)),
    ];
    const branch = branchNameFor(taskId, usedBranches);
    const worktreePath = join(resources.dataDir, '工作副本', taskDirectory(taskId));
    // 同仓库有做完留着的空闲副本就挪过来接着用（见 idle-pool.mjs），没有才新检出一份。
    const reused = await reuseIdleWorktree({
      repoPath: resolvedRepoPath,
      worktreePath,
      branch,
      baseRef,
    });
    if (!reused) {
      await addWorktree({ repoPath: resolvedRepoPath, worktreePath, branch, baseRef });
    }
    try {
      const linkFs = ctx.fs({ readonlyAllow: [resolvedRepoPath] });
      await linkWorktreeDependencies({
        repoPath: resolvedRepoPath,
        worktreePath,
        // 复用来的副本里依赖链接还在：已有的不重建。
        fs: reused
          ? {
              exists: (path) => linkFs.exists(path),
              linkDirectory: async (target, source) => {
                if (await linkFs.exists(target)) return;
                await linkFs.linkDirectory(target, source);
              },
            }
          : linkFs,
      });
    } catch (error) {
      await removeWorktree({
        repoPath: resolvedRepoPath,
        worktreePath,
        fsPath: worktreePath,
        branch,
        guardFs: guardFsFor(resolvedRepoPath),
      });
      throw new Error(`工作副本功能还没准备好（原因：${messageOf(error)}）`, { cause: error });
    }
    const worktreeResolution = await resolvePathForRepo(worktreePath);
    const resolvedWorktreePath = worktreeResolution.path;
    const row = {
      id: newId(),
      taskId,
      memberId,
      repoPath: resolvedRepoPath,
      worktreePath: resolvedWorktreePath,
      branch,
      baseRef,
      allowedPaths,
      status: 'active',
      createdAt: Date.now(),
      mergedCommit: null,
      preMergeHead: null,
      mergedAt: null,
      undoDeadline: null,
    };
    store.insert(row);
    await createCheckpointRecord(row, { tool: 'task-start', label: '任务开工恢复点' });
    const pathResolution = {
      repoPath: pathInfo(repoResolution),
      worktreePath: pathInfo(worktreeResolution),
    };
    emitState('create', [], null, pathResolution);
    return { ...row, pathResolution };
  };

  const listRecords = async () => {
    const rows = store.list();
    const grouped = new Map();
    for (const row of rows) {
      const group = grouped.get(row.repoPath) ?? [];
      grouped.set(row.repoPath, [...group, row]);
    }
    const errors = [];
    const pathResolutions = [];
    for (const [repoPath, group] of grouped) {
      try {
        const repoResolution = await resolvePathForRepo(repoPath);
        const resolvedRepoPath = repoResolution.path;
        const gitRows = await listWorktrees(resolvedRepoPath);
        const existing = new Map();
        for (const row of group) {
          const worktreeResolution = await resolvePathForRepo(row.worktreePath);
          pathResolutions.push({
            repoPath: pathInfo(repoResolution),
            worktreePath: pathInfo(worktreeResolution),
          });
          existing.set(row.worktreePath, await pathExists(worktreeResolution.path));
        }
        const reconciled = reconcileRecords(
          group,
          gitRows,
          undefined,
          (path) => existing.get(path) === true,
        );
        for (let index = 0; index < reconciled.length; index += 1) {
          const next = reconciled[index];
          if (
            isRecord(next) &&
            typeof next['status'] === 'string' &&
            next['status'] !== group[index]?.status
          ) {
            store.setStatus(group[index].id, next['status']);
          }
        }
      } catch (error) {
        errors.push(`这个文件夹（${repoPath}）处理失败：${messageOf(error)}`);
      }
    }
    emitState('list', errors, null, pathResolutions.length > 0 ? pathResolutions : null);
    return store.list();
  };

  /**
   * 副本里的 `.git` 是一个文件，内容形如 `gitdir: <源仓库>/.git/worktrees/<名字>`；
   * 从这里还原出源仓库根，用来清掉源仓库里那条失效登记。不是链接副本（没有这个文件）就返回 null。
   */
  const sourceRepoOfWorktree = async (directory) => {
    if (typeof scopedFs.readText !== 'function') {
      return null;
    }
    let text;
    try {
      const gitFile = join(directory, '.git');
      if (!(await scopedFs.exists(gitFile))) {
        return null;
      }
      text = await scopedFs.readText(gitFile);
    } catch {
      return null;
    }
    const match = /^gitdir:\s*(.+)$/m.exec(String(text));
    if (match === null) {
      return null;
    }
    const worktreesDir = dirname(match[1].trim());
    const dotGitDir = dirname(worktreesDir);
    if (
      basename(worktreesDir).toLowerCase() !== 'worktrees' ||
      basename(dotGitDir).toLowerCase() !== '.git'
    ) {
      return null;
    }
    return dirname(dotGitDir);
  };

  /**
   * 启动时对账：`工作副本` 下库里已无对应行的目录是应用自己留下的临时副本，
   * 产品里直接永久删除（不送回收站），免得越攒越占地方。
   *
   * 两道保险：表读失败、读出来不是列表、或表里一条都没有而磁盘上有目录时一律不删，只记一条提示；
   * 删掉的目录若是 git 链接副本，再去它指着的源仓库跑一次 `git worktree prune`，
   * 免得源仓库的 `.git/worktrees` 里留着指向已删目录的登记。
   * 目录对应的 `pa/<目录名>` 分支只删已并进源仓库主分支的（`git branch -d`），
   * 没并进的留着、在对账结果里记一条，免得把还没合进主分支的改动删丢。
   */
  const reconcileWorktreeDirectories = async () => {
    const removed = [];
    const errors = [];
    const repairNotices = [];
    let notice = '';
    // 基座没给目录列举能力就无从对账，静默跳过，不影响别的功能。
    if (typeof scopedFs.list !== 'function') {
      return { removed, errors, notice };
    }
    const rootDir = join(resources.dataDir, '工作副本');
    if (!(await pathExists(rootDir))) {
      return { removed, errors, notice };
    }
    let names;
    try {
      names = await scopedFs.list(rootDir);
    } catch (error) {
      return { removed, errors: [`工作副本目录读不出来：${messageOf(error)}`], notice };
    }
    let rows;
    try {
      rows = store.list();
    } catch (error) {
      notice = `工作副本对账跳过：工作副本表读不出来（${messageOf(error)}），这次不删任何目录`;
      return { removed, errors, notice };
    }
    if (!Array.isArray(rows)) {
      notice = '工作副本对账跳过：工作副本表读出来不是一个列表，这次不删任何目录';
      return { removed, errors, notice };
    }
    if (rows.length === 0 && names.length > 0) {
      notice = `工作副本对账跳过：工作副本表里一条登记都没有，磁盘上却有 ${names.length} 个目录，这次不删`;
      return { removed, errors, notice };
    }
    const caseInsensitive = process.platform === 'win32';
    const keep = new Set(
      rows.map((row) => directoryKey(taskDirectory(row.taskId), caseInsensitive)),
    );
    // 先记下要删的目录指着的源仓库，再去删：删完目录就读不到 .git 了。
    const sourceRepos = new Map();
    // 目录名 → 它指着的源仓库，删完目录后按它找 `pa/<目录名>` 分支。
    const reposOfName = new Map();
    for (const name of names) {
      if (keep.has(directoryKey(name, caseInsensitive))) {
        continue;
      }
      const repoPath = await sourceRepoOfWorktree(join(rootDir, name));
      if (repoPath === null) {
        continue;
      }
      reposOfName.set(name, repoPath);
      const key = directoryKey(repoPath, caseInsensitive);
      if (!sourceRepos.has(key)) {
        sourceRepos.set(key, repoPath);
      }
    }
    for (const name of names) {
      if (keep.has(directoryKey(name, caseInsensitive))) {
        continue;
      }
      const directory = join(rootDir, name);
      const repoPath = reposOfName.get(name);
      try {
        // 删孤儿目录前同样先护主仓依赖、只拆链接本身；主仓有改不回的链接就这次不删。
        let directories = [''];
        if (repoPath !== undefined) {
          try {
            directories = await workspaceDirectories(repoPath);
          } catch {
            // 包清单读不出来就只查根目录。
          }
        }
        const guard = await prepareWorktreeRemoval({
          fs: repoPath === undefined ? scopedFs : guardFsFor(repoPath),
          repoPath: repoPath ?? '',
          worktreePath: directory,
          directories,
        });
        if (guard.repaired.length > 0) {
          repairNotices.push(`${name}：${formatRepairNotice(guard.repaired)}`);
        }
        if (guard.blocked) {
          for (const message of guard.errors) {
            errors.push(`${name} 这次不删：${message}`);
          }
          continue;
        }
        await scopedFs.remove(directory);
        removed.push(name);
      } catch (error) {
        errors.push(`${name} 删不掉：${messageOf(error)}`);
      }
    }
    for (const repoPath of sourceRepos.values()) {
      try {
        await runGit(['worktree', 'prune'], { cwd: repoPath });
      } catch (error) {
        errors.push(`源仓库（${repoPath}）清工作副本登记失败：${messageOf(error)}`);
      }
    }
    // 登记清干净后再处理分支：分支还挂在工作树登记上时 `git branch -d` 会被 git 拒。
    for (const name of removed) {
      const repoPath = reposOfName.get(name);
      // 不是 git 链接副本，不知道分支在哪个仓库，无从核对，只删目录。
      if (repoPath === undefined) {
        continue;
      }
      const branch = `pa/${name}`;
      let branches;
      try {
        branches = await listBranches(repoPath);
      } catch (error) {
        errors.push(`${name} 的分支查不出来：${messageOf(error)}`);
        continue;
      }
      if (!branches.includes(branch)) {
        continue;
      }
      let mainBranch;
      try {
        mainBranch = await currentBranch(repoPath);
      } catch (error) {
        errors.push(`${name} 对应仓库的主分支查不出来：${messageOf(error)}`);
        continue;
      }
      let checked;
      try {
        checked = await runGitWithStatus(['merge-base', '--is-ancestor', branch, mainBranch], {
          cwd: repoPath,
        });
      } catch (error) {
        errors.push(`${name} 的分支 ${branch} 查合并状态失败：${messageOf(error)}`);
        continue;
      }
      // 不是祖先（exit 1）或查不出结果时一律留着，绝不删还没合进主分支的分支。
      if (checked.code !== 0) {
        errors.push(`${name} 的分支 ${branch} 还没并进主分支（${mainBranch}），保留`);
        continue;
      }
      try {
        await runGit(['branch', '-d', branch], { cwd: repoPath });
      } catch (error) {
        errors.push(`${name} 的分支 ${branch} 删不掉：${messageOf(error)}`);
      }
    }
    return { removed, errors, notice, repairNotices };
  };

  /**
   * 目录和 git 登记都不在了：副本早先已删掉，按已删处理，不再走删除流程报失败。
   * 只要目录还在或 git 里还登记着，就照常交给 removeWorktree 删。
   */
  const worktreeAlreadyGone = async (row) => {
    const fsPath = join(resources.dataDir, '工作副本', taskDirectory(row.taskId));
    try {
      const fs = ctx.fs({ readonlyAllow: [resources.dataDir] });
      if (await fs.exists(row.worktreePath)) {
        return false;
      }
    } catch {
      return false;
    }
    try {
      const listed = await listWorktrees(row.repoPath);
      return !listed.some(
        (item) => sameGitPath(item.path, row.worktreePath) || sameGitPath(item.path, fsPath),
      );
    } catch {
      return false;
    }
  };

  /** 副本早没了，只剩 pa/ 分支要清：分支本来就不在不算错，以“分支真没了”收口。 */
  const removeGoneWorktreeBranch = async (row) => {
    if (!row.branch.startsWith('pa/')) {
      return null;
    }
    try {
      await runGit(['branch', '-D', row.branch], { cwd: row.repoPath });
      return null;
    } catch (error) {
      try {
        const branches = await listBranches(row.repoPath);
        if (!branches.includes(row.branch)) {
          return null;
        }
      } catch {
        // 查不出分支就把删分支的错带回去。
      }
      return messageOf(error);
    }
  };

  /**
   * 过了撤销期的 merged 副本走现有的删除流程：删成功清登记（removeWorktree 里会
   * prune 源仓库、删 pa/ 分支），目录和 git 登记都不在了按已删处理；删不掉把原因发出来、保留登记，下一拍再试。
   */
  const expireMergedWorktrees = async () => {
    const removed = [];
    const errors = [];
    if (disposed) {
      return { removed, errors };
    }
    let rows;
    try {
      rows = store.list();
    } catch (error) {
      if (disposed || isStoreClosedError(error)) {
        return { removed, errors };
      }
      emitState('expire', [`撤回期检查跳过：工作副本表读不出来（${messageOf(error)}）`]);
      return { removed, errors };
    }
    if (!Array.isArray(rows)) {
      emitState('expire', ['撤回期检查跳过：工作副本表读出来不是一个列表']);
      return { removed, errors };
    }
    // 合并走任务中心那批老登记停在 active、没写 mergedAt，只看登记状态够不着；
    // 借基座 reflect 读任务中心（和派活同一个服务名），对上的算已合并。
    let tasks = [];
    try {
      const reflect = ctx['reflect'];
      const center =
        isRecord(reflect) && typeof reflect['get'] === 'function'
          ? reflect['get'](TASK_CENTER_SERVICE)
          : ctx[TASK_CENTER_SERVICE];
      const view =
        isRecord(center) && typeof center['view'] === 'function' ? center['view']() : null;
      tasks = Array.isArray(view?.tasks) ? view.tasks : [];
    } catch {
      tasks = [];
    }
    const taskOf = (taskId) =>
      tasks.find(
        (item) => isRecord(item) && centerTaskIdOf(item['id']) === centerTaskIdOf(taskId),
      ) ?? null;
    const now = Date.now();
    for (const row of rows) {
      const task = taskOf(row.taskId);
      const taskMerge = isRecord(task) && isRecord(task['merge']) ? task['merge'] : null;
      const merged =
        row.status === 'merged' ||
        Number.isFinite(row.mergedAt) ||
        (taskMerge !== null && taskMerge['status'] === 'merged');
      if (!merged) {
        continue;
      }
      const deadline = expireDeadlineOf(row, taskMerge);
      if (deadline === null || now < deadline) {
        continue;
      }
      const directory = taskDirectory(row.taskId);
      try {
        const gone = await worktreeAlreadyGone(row);
        if (disposed) {
          return { removed, errors };
        }
        if (gone) {
          const branchError = await removeGoneWorktreeBranch(row);
          if (disposed) {
            return { removed, errors };
          }
          if (branchError !== null) {
            errors.push(`${directory} 自动删除失败，下次再试：${branchError}`);
            audit(row.taskId, `worktree-expire-${row.id}`, 'worktree_expire_failed', {
              reasons: [branchError],
            });
            continue;
          }
          store.markUndoByWorktree(row.id, {
            state: 'stale',
            reason: '撤回期已过，工作副本已自动删除',
          });
          store.remove(row.id);
          removed.push(directory);
          audit(row.taskId, `worktree-expire-${row.id}`, 'worktree_expired', { deadline });
          continue;
        }
        // 先试着洗干净留给同仓库的下一件活（见 idle-pool.mjs），留不成再整份删。
        if (await parkExpiredWorktree(row)) {
          if (disposed) {
            return { removed, errors };
          }
          store.markUndoByWorktree(row.id, {
            state: 'stale',
            reason: '撤回期已过，工作副本已洗干净留给下一件活复用',
          });
          store.remove(row.id);
          removed.push(directory);
          audit(row.taskId, `worktree-expire-${row.id}`, 'worktree_parked', { deadline });
          continue;
        }
        const result = await removeWorktree({
          repoPath: row.repoPath,
          worktreePath: row.worktreePath,
          fsPath: join(resources.dataDir, '工作副本', directory),
          branch: row.branch,
          guardFs: guardFsFor(row.repoPath),
        });
        if (disposed) {
          return { removed, errors };
        }
        reportDependencyRepair(row, result.repaired ?? []);
        if (result.errors.length > 0) {
          for (const error of result.errors) {
            const reason = formatErrors([error]);
            errors.push(`${directory} 自动删除失败，下次再试：${reason}`);
          }
          audit(row.taskId, `worktree-expire-${row.id}`, 'worktree_expire_failed', {
            reasons: result.errors.map((error) => formatErrors([error])),
          });
          continue;
        }
        store.markUndoByWorktree(row.id, {
          state: 'stale',
          reason: '撤回期已过，工作副本已自动删除',
        });
        store.remove(row.id);
        removed.push(directory);
        audit(row.taskId, `worktree-expire-${row.id}`, 'worktree_expired', { deadline });
      } catch (error) {
        errors.push(`${directory} 自动删除失败，下次再试：${messageOf(error)}`);
        audit(row.taskId, `worktree-expire-${row.id}`, 'worktree_expire_failed', {
          reasons: [messageOf(error)],
        });
      }
    }
    if (!disposed) {
      errors.push(...(await trimIdleWorktrees()));
    }
    if (removed.length > 0 || errors.length > 0) {
      emitState(
        'expire',
        errors,
        null,
        null,
        removed.length > 0 ? `已自动清掉 ${removed.length} 个过了撤回期的工作副本` : '',
      );
    }
    return { removed, errors };
  };

  /**
   * 启动对账顺带清旧副本：任务已通过或已作废、还登记着副本，但分支里没有主线之外的
   * 提交（成员在主仓里提交、副本没用过）就清目录和分支；有提交的不清，发提醒列任务号和分支名。
   * 已并回的副本由 expireMergedWorktrees 按撤回窗口处理，这里跳过。
   */
  const reconcileStaleTaskCopies = async () => {
    const result = { removed: [], kept: [], errors: [], notice: '' };
    let rows;
    try {
      rows = store.list();
    } catch (error) {
      result.notice = `旧副本对账跳过：工作副本表读不出来（${messageOf(error)}）`;
      return result;
    }
    if (!Array.isArray(rows) || rows.length === 0) {
      return result;
    }
    let tasks;
    try {
      const reflect = ctx['reflect'];
      const center =
        isRecord(reflect) && typeof reflect['get'] === 'function'
          ? reflect['get'](TASK_CENTER_SERVICE)
          : ctx[TASK_CENTER_SERVICE];
      const view =
        isRecord(center) && typeof center['view'] === 'function' ? center['view']() : null;
      tasks = Array.isArray(view?.tasks) ? view.tasks : [];
    } catch {
      tasks = [];
    }
    if (tasks.length === 0) {
      return result;
    }
    const extraCommitsOf = async (row) => {
      const mainBranch = await currentBranch(row.repoPath);
      return branchExtraCommits(row.repoPath, mainBranch, row.branch);
    };
    const plan = await planStaleCopyCleanup(rows, tasks, extraCommitsOf);
    for (const row of plan.clean) {
      const directory = taskDirectory(row.taskId);
      try {
        const cleanup = await removeWorktree({
          repoPath: row.repoPath,
          worktreePath: row.worktreePath,
          fsPath: join(resources.dataDir, '工作副本', directory),
          branch: row.branch,
          guardFs: guardFsFor(row.repoPath),
        });
        reportDependencyRepair(row, cleanup.repaired ?? []);
        if (cleanup.errors.length > 0) {
          for (const error of cleanup.errors) {
            result.errors.push(`${directory} 旧副本清理失败，下次再试：${formatErrors([error])}`);
          }
          continue;
        }
        store.markUndoByWorktree(row.id, {
          state: 'stale',
          reason: '任务已通过或作废，副本分支没有主线之外的提交，启动时自动清理',
        });
        store.remove(row.id);
        result.removed.push(directory);
        audit(row.taskId, `worktree-stale-${row.id}`, 'worktree_expired', {
          reason: 'task-finished-without-extra-commits',
        });
      } catch (error) {
        result.errors.push(`${directory} 旧副本清理失败，下次再试：${messageOf(error)}`);
      }
    }
    result.kept = plan.keep;
    result.notice = formatStaleCopyNotice(plan.keep, result.removed.length);
    return result;
  };

  const removeRecord = async (payload) => {
    const row = findRecord(payload);
    if (row === null) {
      emitState('remove', ['找不到要删除的工作副本']);
      return;
    }
    const deadline = undoDeadlineOf(row);
    if (row.status === 'merged' && deadline !== null && Date.now() < deadline) {
      emitState('remove', [
        `改动生效后 24 小时内还可以撤回，暂时不能删除工作副本；撤回截止 ${formatTime(deadline)}`,
      ]);
      return;
    }
    const result = await removeWorktree({
      repoPath: row.repoPath,
      worktreePath: row.worktreePath,
      // 文件接口删目录必须用基座授权作用域内的路径（git 解出的长路径是同一目录的另一个字面，
      // 核 scope 会被判越界）；作用域内路径由插件私有数据目录 + 任务名重建。
      fsPath: join(resources.dataDir, '工作副本', taskDirectory(row.taskId)),
      branch: row.branch,
      guardFs: guardFsFor(row.repoPath),
    });
    reportDependencyRepair(row, result.repaired ?? []);
    // 真副本没清干净就保留登记：之前删失败也照删记录，界面上“删了”，分支和目录还在。
    if (result.errors.length > 0) {
      emitState(
        'remove',
        result.errors.map((error) => formatErrors([error])),
      );
      return;
    }
    store.markUndoByWorktree(row.id, {
      state: 'stale',
      reason: '工作副本已删除，改动已不在里面',
    });
    store.remove(row.id);
    emitState('remove');
  };

  // 双方案未选中的那份：保留登记记录用于回放，但按 M10 删除流程清掉真 worktree。
  const discardRecord = async (payload) => {
    const row = findRecord(payload);
    if (row === null) {
      emitState('discard', ['找不到要放弃的工作副本']);
      return;
    }
    const result = await removeWorktree({
      repoPath: row.repoPath,
      worktreePath: row.worktreePath,
      fsPath: join(resources.dataDir, '工作副本', taskDirectory(row.taskId)),
      branch: row.branch,
      guardFs: guardFsFor(row.repoPath),
    });
    reportDependencyRepair(row, result.repaired ?? []);
    if (result.errors.length > 0) {
      emitState(
        'discard',
        result.errors.map((error) => formatErrors([error])),
      );
      return;
    }
    store.setStatus(row.id, 'discarded');
    store.markUndoByWorktree(row.id, {
      state: 'stale',
      reason: '工作副本已放弃，改动已不在里面',
    });
    emitState('discard');
  };

  const setNoteRecord = (payload) => {
    const row = findRecord(payload);
    if (row === null) {
      emitState('setNote', ['找不到这个工作副本']);
      return;
    }
    store.setNote(row.id, str(payload['note']));
    emitState('setNote');
  };

  const buildMergeInfo = (row, targetBranch, preview, diff, message) => ({
    taskId: row.taskId,
    targetBranch,
    branch: row.branch,
    clean: preview.clean,
    conflict: !preview.clean,
    tree: preview.tree,
    conflicts: [...preview.conflicts],
    stat: diff.stat,
    files: [...diff.files],
    ...(message === undefined ? {} : { message }),
  });

  /**
   * 预演一次并回：merge 这条只算冲突、不标 needs_decision、也不在这里发状态——
   * 真合并和冲突退回都由 mergeRecord 决定后只发一次状态，派活才不会在预演那条上抢先收到结果。
   * 手动 previewMerge 仍照旧标 needs_decision、把冲突报出来给人看。
   */
  const previewRecord = async (payload, op) => {
    const row = findRecord(payload);
    if (row === null) {
      emitState(op, ['找不到这个工作副本']);
      return null;
    }
    const targetBranch = str(payload['targetBranch'], 'main');
    const preview = await previewMerge(row.repoPath, targetBranch, row.branch);
    const diff = await diffChanges(row.repoPath, targetBranch, row.branch);
    const info = buildMergeInfo(row, targetBranch, preview, diff);
    const errors = preview.clean
      ? []
      : [`预演有冲突，没有并回；冲突文件：${preview.conflicts.join('、')}`];
    if (!preview.clean && op !== 'merge') {
      store.setStatus(row.id, 'needs_decision');
    }
    if (op !== 'merge') {
      emitState(op, errors, info);
    }
    return { row, targetBranch, preview, diff, info };
  };

  const mergeRecord = async (payload) => {
    const prepared = await previewRecord(payload, 'merge');
    if (prepared === null) {
      return;
    }
    const { row, targetBranch, preview, diff, info } = prepared;
    if (!preview.clean) {
      // 并回撞冲突：把原项目最新提交合进副本，冲突标记留在副本里让原成员解；
      // 副本照旧标 needs_decision 表示还没并回去，但不再停着等主脑——派活接到
      // conflict 就退回原会话对齐；对齐后再并会走干净那路把状态改成 merged。
      store.setStatus(row.id, 'needs_decision');
      let mergeError = '';
      try {
        await mergeTargetIntoWorktree(row.worktreePath, targetBranch);
      } catch (error) {
        mergeError = messageOf(error);
      }
      const reason = `并回撞冲突：在副本里合进原项目最新提交、解冲突、重跑验收；冲突文件：${preview.conflicts.join('、')}`;
      emitState('merge', [`${reason}${mergeError === '' ? '' : `；合原项目没成：${mergeError}`}`], {
        ...info,
        conflict: true,
      });
      return;
    }
    const result = await mergeWorktree({
      repoPath: row.repoPath,
      targetBranch,
      branch: row.branch,
      taskId: row.taskId,
    });
    const mergedAt = Date.now();
    const undoDeadline = mergedAt + DAY_MS;
    store.updateMerge(row.id, {
      status: 'merged',
      preMergeHead: result.preMergeHead,
      mergedCommit: result.mergedCommit,
      mergedAt,
      undoDeadline,
    });
    // 任务通过后，副本里的写入已经进了主线：这些快照不再是可回滚的按钮。
    store.markUndoByWorktree(row.id, {
      state: 'merged',
      reason: '任务已通过，改动已并回原项目',
    });
    const notice = mergeNotice(diff.files.length, undoDeadline);
    emitState('merge', [], buildMergeInfo(row, targetBranch, preview, diff, notice));
    // 收副本：并回后顺手查主仓依赖链接有没有被副本里的安装改走，改走的改回来。
    await guardMainDependencies(row);
  };

  const undoRecord = async (payload) => {
    const row = findRecord(payload);
    if (row === null) {
      emitState('undo', ['找不到这个工作副本']);
      return;
    }
    const targetBranch = str(payload['targetBranch'], 'main');
    const result = await undoMerge({
      repoPath: row.repoPath,
      targetBranch,
      preMergeHead: row.preMergeHead,
      mergedCommit: row.mergedCommit,
      mergedAt: row.mergedAt,
    });
    store.updateMerge(row.id, {
      status: 'active',
      preMergeHead: null,
      mergedCommit: null,
      mergedAt: null,
      undoDeadline: null,
    });
    emitState('undo', [], {
      taskId: row.taskId,
      targetBranch,
      branch: row.branch,
      clean: true,
      tree: result.head,
      conflicts: [],
      stat: '',
      files: [],
      message: `已撤回这次生效的改动，原项目已退回到并回前的版本（${result.head}）`,
    });
  };

  /**
   * 撤销单条写入：快照、路径、内容哈希三样都对上才动文件；恢复会覆盖或删除，先走审批卡。
   * 合并过的条目状态已是 merged，这里不会再给按钮，避免把主线改动假装能回滚。
   */
  const undoWriteRecord = async (payload) => {
    const id = str(payload['id']);
    const entry = id === '' ? null : store.getUndo(id);
    if (entry === null) {
      emitState('undoWrite', ['找不到这条撤回记录'], null, null, '', null, null, null, null, {
        kind: 'failed',
        entryId: id,
        relativePath: '',
        reason: '找不到这条撤回记录',
      });
      return;
    }
    const row = store.getById(entry.worktreeId);
    if (row === null) {
      emitState(
        'undoWrite',
        ['工作副本已删除，这条记录没法撤回'],
        null,
        null,
        '',
        null,
        null,
        null,
        null,
        {
          kind: 'failed',
          entryId: entry.id,
          relativePath: entry.relativePath,
          reason: '工作副本已删除，这条记录没法撤回',
        },
      );
      return;
    }
    const validate = async () =>
      canUndoWrite({
        entry,
        row,
        currentText: await readCurrentText(row, entry.path),
        now: Date.now(),
      });
    let checked = await validate();
    if (disposed) {
      return;
    }
    if (checked.needsRelabel === true) {
      // 上次已经把文件写回去了，只是记录没标上：这次不动文件，只补标记录。
      const marked = markUndoneWithRetry(store, entry.id);
      if (marked === null) {
        emitState(
          'undoWrite',
          ['文件早就回退好了，但撤回记录还是没补标上，请重试'],
          null,
          null,
          '',
          null,
          null,
          null,
          null,
          {
            kind: 'failed',
            entryId: entry.id,
            relativePath: entry.relativePath,
            reason: '文件早就回退好了，但撤回记录还是没补标上，请重试',
          },
        );
        return;
      }
      audit(entry.taskId, `wt-undo-${entry.id}`, 'path', {
        action: 'worktree_undo_relabel',
        entryId: entry.id,
        path: entry.path,
        kind: entry.kind,
        beforeHash: entry.beforeHash,
        afterHash: entry.afterHash,
      });
      emitState(
        'undoWrite',
        [],
        null,
        null,
        '这条早就撤回了，记录补标好了',
        null,
        null,
        null,
        null,
        {
          kind: 'failed',
          entryId: entry.id,
          relativePath: entry.relativePath,
          reason: '这条早就撤回了，记录补标好了',
        },
      );
      return;
    }
    if (!checked.ok) {
      emitState('undoWrite', [checked.reason], null, null, '', null, null, null, null, {
        kind: 'failed',
        entryId: entry.id,
        relativePath: entry.relativePath,
        reason: checked.reason,
      });
      return;
    }
    if (entry.risk === 'danger') {
      const approvalId = `wt-undo-${entry.id}-${newUndoId()}`;
      pendingEntryApprovals.set(entry.id, approvalId);
      // 等批准期间刷一次状态，撤回记录这才会带上 pendingApprovalId；有结果后各分支的状态就不再带。
      emitState('undoApprovalPending', [], null, null, '', null, null, null, null, null);
      ctx.emit(APPROVAL_COMMAND_EVENT, {
        type: APPROVAL_COMMAND_EVENT,
        pluginId: PLUGIN_ID,
        op: 'enqueue',
        sessionId: APPROVAL_SESSION,
        taskId: entry.taskId,
        approvalId,
        card: buildUndoApprovalCard(entry, row, approvalId),
      });
      const decision = await waitUndoApproval(
        approvalId,
        'undoWrite',
        entry.id,
        entry.id,
        entry.relativePath,
      );
      pendingEntryApprovals.delete(entry.id);
      if (!decision.allowed) {
        audit(entry.taskId, approvalId, 'path', {
          action: 'worktree_undo_denied',
          entryId: entry.id,
          path: entry.path,
          reason: decision.reason,
        });
        // 超时和卸载的提醒连同 denied 结果由 settle 一起发，这里只补普通拒绝的提醒。
        if (decision.timedOut !== true && decision.unloaded !== true) {
          emitState(
            'undoWrite',
            [],
            null,
            null,
            '没能撤回：审批没通过，文件保持原样',
            null,
            null,
            null,
            null,
            {
              kind: 'denied',
              entryId: entry.id,
              relativePath: entry.relativePath,
              reason: '审批没通过，文件保持原样',
            },
          );
        }
        return;
      }
      // 批准到执行之间用户可能又改了文件，执行前再核一次，不能拿旧哈希覆盖新内容。
      checked = await validate();
      if (disposed) {
        return;
      }
      if (!checked.ok) {
        emitState('undoWrite', [checked.reason], null, null, '', null, null, null, null, {
          kind: 'failed',
          entryId: entry.id,
          relativePath: entry.relativePath,
          reason: checked.reason,
        });
        return;
      }
    }
    const fs = worktreeFs(row);
    if (entry.beforeText === null) {
      await fs.remove(entry.path);
    } else {
      await fs.writeTextAtomic(entry.path, entry.beforeText);
    }
    const marked = markUndoneWithRetry(store, entry.id);
    if (marked === null) {
      emitState(
        'undoWrite',
        [],
        null,
        null,
        `文件已回退，但这条撤回记录没改过来：${entry.relativePath}，请重试`,
        null,
        null,
        null,
        null,
        {
          kind: 'failed',
          entryId: entry.id,
          relativePath: entry.relativePath,
          reason: `文件已回退，但这条撤回记录没改过来：${entry.relativePath}，请重试`,
        },
      );
      return;
    }
    audit(entry.taskId, `wt-undo-${entry.id}`, 'path', {
      action: 'worktree_undo',
      entryId: entry.id,
      path: entry.path,
      kind: entry.kind,
      beforeHash: entry.beforeHash,
      afterHash: entry.afterHash,
    });
    emitState(
      'undoWrite',
      [],
      null,
      null,
      `已撤回：${entry.relativePath}`,
      null,
      null,
      null,
      null,
      { kind: 'done', entryId: entry.id, relativePath: entry.relativePath, reason: '' },
    );
  };

  /** 越界披露才用无作用域的受控文件句柄；副本内的写入一律走 ctx.fs(scope)。 */
  const writeResourceFile = async (path, text) => {
    const handle = await resources.file.open(path);
    try {
      await handle.write(text);
    } finally {
      handle.dispose();
    }
  };

  const requestDisclosure = async (
    row,
    originalPath,
    target,
    targetResolution,
    check,
    text,
    approvalId,
  ) => {
    const card = {
      id: `card-${approvalId}`,
      taskId: row.taskId,
      approvalId,
      source: 'member',
      type: DISCLOSURE_APPROVAL_TYPE,
      category: DISCLOSURE_APPROVAL_TYPE,
      command: `write ${target}`,
      paths: [originalPath, check.normalizedPath],
      workCopy: row.worktreePath,
      reversible: true,
      why: '这次修改会改到工作副本以外的文件，需要提前告知并经你确认后再执行',
      ifNot: '不提前确认就直接保存，可能会改到工作副本以外的文件',
      alternative: '撤回方式：这次越界写入不进撤回中心，需按审批记录手工处理，别自动猜用户文件',
      sessionSkipAvailable: false,
    };
    ctx.emit(APPROVAL_COMMAND_EVENT, {
      type: APPROVAL_COMMAND_EVENT,
      pluginId: PLUGIN_ID,
      op: 'enqueue',
      sessionId: APPROVAL_SESSION,
      taskId: row.taskId,
      approvalId,
      card,
    });

    const decision = await new Promise((resolveDecision) => {
      pendingDisclosures.set(approvalId, resolveDecision);
    });
    if (decision.allowed) {
      await writeResourceFile(target, text);
      recordNonUndoableRecord(row, {
        tool: 'worktree-write-outside',
        label: `将修改工作副本以外的文件：${check.relativePath}`,
        reason: '无法撤回：这个文件在工作副本以外，没有恢复点可以退回',
        paths: [target],
        relativePath: check.relativePath,
      });
      audit(row.taskId, approvalId, 'disclosure', {
        allowed: true,
        path: originalPath,
        normalizedPath: check.normalizedPath,
        workCopy: row.worktreePath,
        reason: decision.reason,
      });
      emitPath({
        taskId: row.taskId,
        path: originalPath,
        result: 'disclosed',
        normalizedPath: check.normalizedPath,
        relativePath: check.relativePath,
        reason: '披露批准后已执行',
        pathResolution: pathInfo(targetResolution),
        normalized: targetResolution.normalized,
        approvalId,
      });
    } else {
      audit(row.taskId, approvalId, 'disclosure', {
        allowed: false,
        path: originalPath,
        normalizedPath: check.normalizedPath,
        workCopy: row.worktreePath,
        reason: decision.reason,
      });
      emitPath({
        taskId: row.taskId,
        path: originalPath,
        result: 'outside',
        normalizedPath: check.normalizedPath,
        relativePath: check.relativePath,
        reason: '披露被拒绝，未执行',
        pathResolution: pathInfo(targetResolution),
        normalized: targetResolution.normalized,
        approvalId,
      });
    }
    emitState('write');
  };

  const checkRecordPath = async (payload, shouldWrite) => {
    const row = findRecord(payload);
    if (row === null) {
      emitState(shouldWrite ? 'write' : 'checkPath', ['找不到这个工作副本']);
      return;
    }
    const path = str(payload['path']);
    if (path === '') {
      emitState(shouldWrite ? 'write' : 'checkPath', ['缺少 path']);
      return;
    }
    // 命令层是 async：先把用户给的（可能带短名的）路径解成长路径，再交给同步白名单判断。
    const targetResolution = await resolvePathForRepo(path, row.worktreePath);
    const target = targetResolution.path;
    const check = checkWritePath({
      worktreePath: row.worktreePath,
      candidatePath: target,
      allowedPaths: row.allowedPaths,
    });
    const approvalId =
      shouldWrite && check.result === 'outside'
        ? `wt-disclosure-${row.id}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`
        : undefined;
    emitPath({
      taskId: row.taskId,
      path,
      ...check,
      pathResolution: pathInfo(targetResolution),
      normalized: targetResolution.normalized,
      ...(approvalId === undefined ? {} : { approvalId }),
    });
    if (check.result === 'blocked') {
      auditBlocked(row.taskId, path, check.normalizedPath, check.reason);
    }
    if (shouldWrite && check.result === 'allowed') {
      const text = str(payload['text']);
      const beforeText = await readCurrentText(row, target);
      if (
        !isTextSnapshotSafe(text) ||
        snapshotTooLarge(text) ||
        !isTextSnapshotSafe(beforeText ?? '') ||
        snapshotTooLarge(beforeText)
      ) {
        emitState('write', [
          '目标文件不是可留快照的纯文本或超过 256 KB，这次没写；不能留假撤回记录',
        ]);
        return;
      }
      await createCheckpointRecord(row, {
        tool: 'worktree-write',
        label: `写入 ${check.relativePath} 前恢复点`,
      });
      const afterText = await worktreeFs(row)
        .writeText(target, text)
        .then(() => readCurrentText(row, target));
      if (afterText === null) {
        emitState('write', ['文件写完读不回来，没留下撤回快照']);
        return;
      }
      const { kind, risk } = classifyWrite(beforeText);
      const createdAt = nextUndoTimestamp();
      store.insertUndo({
        id: newUndoId(),
        worktreeId: row.id,
        taskId: row.taskId,
        conversationId: conversationIdOf(row.taskId),
        memberId: row.memberId,
        path: target,
        relativePath: check.relativePath,
        kind,
        risk,
        state: 'available',
        reason: '',
        beforeText,
        afterText,
        beforeHash: beforeText === null ? null : sha256(beforeText),
        afterHash: sha256(afterText),
        createdAt,
        deadline: createdAt + UNDO_WINDOW_MS,
        undoneAt: null,
      });
      emitState('write');
      return;
    }
    if (shouldWrite && check.result === 'outside') {
      await requestDisclosure(
        row,
        path,
        target,
        targetResolution,
        check,
        str(payload['text']),
        approvalId,
      );
      return;
    }
    emitState(shouldWrite ? 'write' : 'checkPath');
  };

  // 命令入口是事件回调，基座不 await：连点两下删除会两条命令同时跑 git，抢
  // .git/packed-refs.lock 后 branch -D 报 "could not delete reference"，分支留在仓库里。
  // 统一排队串行执行，同一个仓库的命令不会互相踩。
  let commandQueue = Promise.resolve();
  const enqueueCommand = (run) => {
    const runIfAlive = () => (disposed ? undefined : run());
    const next = commandQueue.then(runIfAlive, runIfAlive);
    commandQueue = next.catch(() => undefined);
    return next;
  };

  // requestDisclosure 与路径事件共用同一个 approvalId，界面据此把披露卡和写操作对上。
  ctx.effect(() => {
    const stop = ctx.on(WORKTREES_COMMAND_EVENT, async (payload) => {
      if (!isRecord(payload)) {
        return;
      }
      await enqueueCommand(async () => {
        const op = str(payload['op']);
        try {
          switch (op) {
            case 'state':
            case 'undoHistory':
              emitState('state');
              return;
            case 'undoHistoryPage': {
              // 撤回中心翻到更早的记录：状态只带一页，界面按 offset 接着往前取。
              const offsetValue = Number(payload['offset']);
              const offset =
                Number.isFinite(offsetValue) && offsetValue > 0 ? Math.floor(offsetValue) : 0;
              emitState('undoHistoryPage', [], null, null, '', null, null, null, { offset });
              return;
            }
            case 'checkpointHistoryPage': {
              // 恢复点单独按页取：写入记录再多也挤不掉，照 undoHistoryPage 的写法带 offset。
              const offsetValue = Number(payload['offset']);
              const offset =
                Number.isFinite(offsetValue) && offsetValue > 0 ? Math.floor(offsetValue) : 0;
              emitState(
                'checkpointHistoryPage',
                [],
                null,
                null,
                '',
                null,
                null,
                null,
                null,
                null,
                null,
                { offset },
              );
              return;
            }
            case 'create':
              await createRecord(payload);
              return;
            case 'list':
              await listRecords();
              return;
            case 'remove':
              await removeRecord(payload);
              return;
            case 'discard':
              await discardRecord(payload);
              return;
            case 'setNote':
              setNoteRecord(payload);
              return;
            case 'write':
              await checkRecordPath(payload, true);
              return;
            case 'checkPath':
              await checkRecordPath(payload, false);
              return;
            case 'previewMerge':
              await previewRecord(payload, 'previewMerge');
              return;
            case 'diff': {
              const row = findRecord(payload);
              if (row === null) {
                emitState('diff', ['找不到这个工作副本']);
                return;
              }
              const targetBranch = str(payload['targetBranch'], 'main');
              const diff = await diffChanges(row.repoPath, targetBranch, row.branch);
              emitState('diff', [], {
                taskId: row.taskId,
                targetBranch,
                branch: row.branch,
                clean: true,
                tree: '',
                conflicts: [],
                stat: diff.stat,
                files: [...diff.files],
              });
              return;
            }
            case 'merge':
              await mergeRecord(payload);
              return;
            case 'undo':
              await undoRecord(payload);
              return;
            case 'checkpoint': {
              const row = findRecord(payload);
              if (row === null) {
                emitState('checkpoint', ['找不到这个工作副本']);
                return;
              }
              await createCheckpointRecord(row, payload);
              emitState('checkpoint');
              return;
            }
            case 'recordNonUndoable': {
              const row = findRecord(payload);
              if (row === null) {
                emitState('recordNonUndoable', ['找不到这个工作副本']);
                return;
              }
              recordNonUndoableRecord(row, payload);
              emitState('recordNonUndoable');
              return;
            }
            case 'findCheckpointBefore': {
              const row = resolveRowFromPayload(payload);
              if (row === null) {
                emitState('findCheckpointBefore', [], null, null, '', null, {
                  reason: '找不到这个工作副本',
                });
                return;
              }
              const atValue = Number(payload['at']);
              const at = Number.isFinite(atValue) ? atValue : Date.now();
              const checkpoint = findCheckpointRecord(row, at);
              if (checkpoint === null) {
                emitState('findCheckpointBefore', [], null, null, '', null, {
                  reason: checkpointReasonBefore(row, at),
                });
                return;
              }
              emitState('findCheckpointBefore', [], null, null, '', null, {
                id: checkpoint.id,
                label: checkpoint.label,
                createdAt: checkpoint.createdAt,
              });
              return;
            }
            case 'findCheckpointForMessage': {
              const messageId = str(payload['messageId']);
              // 派活记的会话工作目录只在内存里，重启后就没了；worktreeId 和 cwd 都不给时
              // 在所有副本的记录里按 messageId 找。给了一个就只在这个副本里找。
              const scoped = str(payload['worktreeId']) !== '' || str(payload['cwd']) !== '';
              const row = scoped ? resolveRowFromPayload(payload) : null;
              if (scoped && row === null) {
                // 登记已经删掉（副本删了或从没存在），按「并回或放弃」这一句回，原因仍然只有四种。
                emitState('findCheckpointForMessage', [], null, null, '', null, null, {
                  reason: '这个工作副本已经并回或放弃',
                });
                return;
              }
              const rows = row === null ? store.list() : [row];
              const checkpoint = findCheckpointRecordByMessage(rows, messageId);
              if (checkpoint === null) {
                emitState('findCheckpointForMessage', [], null, null, '', null, null, {
                  reason: checkpointReasonForMessage(rows, messageId),
                });
                return;
              }
              emitState('findCheckpointForMessage', [], null, null, '', null, null, {
                id: checkpoint.id,
                label: checkpoint.label,
                createdAt: checkpoint.createdAt,
              });
              return;
            }
            case 'previewUndoCheckpoint': {
              const id = str(payload['id']);
              const entry = id === '' ? null : store.getUndo(id);
              const row = entry === null ? null : store.getById(entry.worktreeId);
              if (entry === null || row === null || !isCheckpointRecord(entry)) {
                emitState('previewUndoCheckpoint', ['找不到这条恢复点']);
                return;
              }
              try {
                const preview = await buildCheckpointPreview(entry, row);
                emitState('previewUndoCheckpoint', [], null, null, '', preview);
              } catch (error) {
                emitState('previewUndoCheckpoint', [messageOf(error)]);
              }
              return;
            }
            case 'undoDetail': {
              // 看撤回记录的前后全文：直接从记录里取存好的 beforeText/afterText，
              // 列表只截前 120 字，这里不另读文件，也不用受控句柄。
              const id = str(payload['id']);
              const entry = id === '' ? null : store.getUndo(id);
              if (entry === null) {
                emitState('undoDetail', ['找不到这条改动记录']);
                return;
              }
              if (isNonUndoableRecord(entry) || isCheckpointRecord(entry)) {
                emitState('undoDetail', ['这条没有可看的改动前后全文']);
                return;
              }
              if (entry.state !== 'available') {
                emitState('undoDetail', ['这条已经撤回过了']);
                return;
              }
              if (Date.now() >= entry.deadline) {
                emitState('undoDetail', ['过了 24 小时，这处改动不能再撤，也不再给看全文']);
                return;
              }
              audit(entry.taskId, `wt-undo-detail-${entry.id}`, 'path', {
                action: 'worktree_undo_detail',
                entryId: entry.id,
                path: entry.path,
                kind: entry.kind,
              });
              emitState('undoDetail', [], null, null, '', null, null, null, null, null, {
                id: entry.id,
                beforeText:
                  entry.beforeText === null || entry.beforeText === undefined
                    ? null
                    : entry.beforeText,
                afterText: typeof entry.afterText === 'string' ? entry.afterText : '',
              });
              return;
            }
            case 'undoCheckpoint':
              await undoCheckpointRecord(payload);
              return;
            case 'undoWrite':
              await undoWriteRecord(payload);
              return;
            default:
              emitState(op, [`不认识这个工作副本操作（${op}）`]);
          }
        } catch (error) {
          if (disposed || isStoreClosedError(error)) {
            return;
          }
          emitState(op, [messageOf(error)]);
        }
      });
    });
    return () => {
      disposed = true;
      stop();
    };
  }, 'worktrees:commands');

  /**
   * 启动对账清源仓库里 initializing 锁死、目录已不在的旧登记：源仓库取登记表里出现过的那几个。
   */
  const reconcileDeadRegistrations = async () => {
    const rootDir = join(resources.dataDir, '工作副本');
    let rows;
    try {
      rows = store.list();
    } catch {
      return { cleaned: [], errors: [] };
    }
    if (!Array.isArray(rows) || rows.length === 0) {
      return { cleaned: [], errors: [] };
    }
    const roots = [rootDir];
    try {
      if (await pathExists(rootDir)) {
        roots.push(await scopedFs.realpath(rootDir));
      }
    } catch {
      // 真实路径解不出来就只按作用域内路径比。
    }
    const repoPaths = [...new Set(rows.map((row) => str(row.repoPath)).filter(Boolean))];
    return pruneDeadInitializingWorktrees({
      repoPaths,
      roots,
      exists: (path) => scopedFs.exists(path),
    });
  };

  /**
   * 启动对账：只在后台跑，不挡插件装载；排在命令队列最前面，用户操作等它跑完再动 git，不抢锁。
   * 整段用 withGitLockRetry 圈成撞锁即放弃：.git/index.lock 被占时不按默认最长 10 分钟等，
   * 这次没清掉的下次启动或到期定时器再清。
   */
  const runStartupReconcile = async () => {
    // 先清过了撤销期的 merged 副本：删成功的登记和目录都没了，剩下的登记照旧由对账保留。
    await expireMergedWorktrees();
    if (disposed) {
      return;
    }
    // 再清任务已通过或作废、分支没有主线之外提交的旧副本；有提交的留着并发提醒。
    const staleReconcile = await reconcileStaleTaskCopies();
    if (disposed) {
      return;
    }
    // 再对账：库里已无登记的副本目录清掉（应用自己产生的临时副本，永久删除）。
    const startupReconcile = await reconcileWorktreeDirectories();
    if (disposed) {
      return;
    }
    // 最后清 initializing 锁死的死登记：上面删目录、prune 过之后剩下的才是真锁死的。
    const deadRegistrations = await reconcileDeadRegistrations();
    if (disposed) {
      return;
    }
    const notices = [
      staleReconcile.notice,
      startupReconcile.notice !== ''
        ? startupReconcile.notice
        : startupReconcile.removed.length > 0
          ? `已清掉 ${startupReconcile.removed.length} 个库里已无登记的工作副本目录`
          : '',
      ...(startupReconcile.repairNotices ?? []),
      formatDeadRegistrationNotice(deadRegistrations.cleaned),
    ].filter((text) => text !== '');
    const startupNotice = notices.join('；');
    const startupErrors = [
      ...staleReconcile.errors,
      ...startupReconcile.errors,
      ...deadRegistrations.errors,
    ];
    if (startupNotice !== '' || startupErrors.length > 0) {
      emitState('reconcile', startupErrors, null, null, startupNotice);
    }
  };
  const startupReconcile = enqueueCommand(() =>
    withGitLockRetry(STARTUP_LOCK_RETRY, runStartupReconcile),
  ).catch((error) => {
    if (disposed || isStoreClosedError(error)) {
      return;
    }
    emitState('reconcile', [`启动对账失败：${messageOf(error)}`]);
  });
  startupReconcileByCtx.set(ctx, startupReconcile);

  // 每小时查一次过了撤销期的 merged 副本；定时器在插件卸载时一起释放。
  const setExpireTimer =
    typeof resources?.timer?.setInterval === 'function'
      ? (callback, ms) => resources.timer.setInterval(callback, ms)
      : (callback, ms) => globalThis.setInterval(callback, ms);
  const expireTimer = setExpireTimer(() => {
    if (disposed) {
      return;
    }
    void expireMergedWorktrees().catch((error) => {
      emitState('expire', [`撤回期检查失败：${messageOf(error)}`]);
    });
  }, EXPIRE_CHECK_MS);
  ctx.effect(
    () => () => {
      disposed = true;
      if (typeof expireTimer?.dispose === 'function') {
        void expireTimer.dispose();
      } else if (expireTimer !== null && expireTimer !== undefined) {
        globalThis.clearInterval(expireTimer);
      }
    },
    'worktrees:expire',
  );

  emitState('ready');
}
