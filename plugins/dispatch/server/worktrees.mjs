/** M9 派活插件：工作副本、检查点与退回文件（从 server/index.mjs 的 apply 闭包里拆出来的一块）。 */
import { resolve } from 'node:path';
import { setTimeout, clearTimeout } from 'node:timers';
import { isRecord, str } from './util.mjs';

const WORKTREES_STORE_SERVICE = 'worktrees:store';
/** 发话前打点后等多久回帧：没等到就收掉监听，不算失败也不挡活。 */
const CHECKPOINT_WATCH_TIMEOUT_MS = 30_000;
/** 退回文件时等工作副本回帧：找恢复点、预览都算快的；撤回要等人批审批卡，等得久些。 */
const RESTORE_FIND_TIMEOUT_MS = 30_000;
const RESTORE_UNDO_TIMEOUT_MS = 600_000;
/** 会话工作目录表只留最近这么多条：只看在场的对话，攒着不清理会一直涨。 */
const SESSION_CWD_LIMIT = 500;

/**
 * 建工作副本这块：按编号找工作副本路径、发话前钉恢复点、「回到这句之前」退文件都在里面。
 * shared 是各块共用的东西（ctx、resources、state、跟着块走的可变数据、还没拆成块的公共动作），
 * 见 docs/模块/dispatch.md「服务端怎么拆块」。块之间互相调用一律在调用时经 shared 取。
 */
export function createWorktrees(shared) {
  /** 用 worktrees 插件现有 store 服务把 worktree 编号/任务号解析成工作副本路径。 */
  function worktreeCwdOf(worktree) {
    if (worktree === undefined || worktree === null || worktree === '') {
      return { ok: true, cwd: undefined };
    }
    const key = typeof worktree === 'string' ? worktree : '';
    if (key === '') {
      return { ok: false, message: '工作副本编号无效，任务未派发' };
    }
    const store = shared.ctx[WORKTREES_STORE_SERVICE];
    if (store === null || typeof store !== 'object') {
      return { ok: false, message: `工作副本记录暂时不可用，任务未派发（编号：${key}）` };
    }
    let row = null;
    try {
      if (typeof store.getById === 'function') {
        row = store.getById(key);
      }
      if ((row === null || row === undefined) && typeof store.getByTask === 'function') {
        row = store.getByTask(key);
      }
      if ((row === null || row === undefined) && typeof store.list === 'function') {
        const rows = store.list();
        if (Array.isArray(rows)) {
          row =
            rows.find(
              (item) =>
                isRecord(item) &&
                (item['worktreePath'] === key || item['id'] === key || item['taskId'] === key),
            ) ?? null;
        }
      }
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      return { ok: false, message: `查看工作副本失败（原因：${reason}）` };
    }
    if (!isRecord(row) || typeof row['worktreePath'] !== 'string' || row['worktreePath'] === '') {
      return { ok: false, message: `找不到工作副本（编号：${key}），任务未派发` };
    }
    return { ok: true, cwd: row['worktreePath'] };
  }

  /** 发话前打点的回帧监听：挂着的都记在这，回帧、超时或卸载时收掉。 */
  const checkpointWatches = new Set();

  function emitWorktree(op, payload) {
    shared.ctx.emit(shared.WORKTREES_COMMAND_EVENT, { ...payload, op });
  }

  /** 发话轮数按任务记：同一件活每发一次话就算一轮，退回重说、接着做都接着涨。 */
  const promptRounds = new Map();
  function nextPromptRound(taskId) {
    const round = (promptRounds.get(taskId) ?? 0) + 1;
    promptRounds.set(taskId, round);
    return round;
  }

  /** 同一个目录在 Windows 上可能大小写、斜杠写法不同，比之前先规范一下。 */
  function samePath(left, right) {
    if (left === '' || right === '') return false;
    const a = resolve(left);
    const b = resolve(right);
    return process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b;
  }

  /** 发话用的 cwd 是不是工作副本：按路径在 worktrees 存档里找那一行；原仓库、默认目录找不到，不打点。 */
  function worktreeRowForCwd(cwd) {
    if (cwd === '') return null;
    const store = shared.ctx[WORKTREES_STORE_SERVICE];
    if (store === null || typeof store !== 'object') return null;
    try {
      if (typeof store.list === 'function') {
        const rows = store.list();
        if (Array.isArray(rows)) {
          return (
            rows.find((item) => isRecord(item) && samePath(str(item['worktreePath']), cwd)) ?? null
          );
        }
      }
      if (typeof store.getById === 'function') {
        const row = store.getById(cwd);
        if (isRecord(row)) return row;
      }
      if (typeof store.getByTask === 'function') {
        const row = store.getByTask(cwd);
        if (isRecord(row)) return row;
      }
    } catch {
      return null;
    }
    return null;
  }

  /** 检查点成没成要等 worktrees 回帧：挂一支一次性监听，失败帧到了发通知；超时没回帧就收掉。 */
  function watchCheckpointFailure(taskId, round) {
    let stop = null;
    let cancel = null;
    const settle = () => {
      cancel?.dispose?.();
      if (stop !== null) {
        checkpointWatches.delete(settle);
        stop();
        stop = null;
      }
    };
    stop = shared.ctx.on(shared.WORKTREES_STATE_EVENT, (payload) => {
      const state = isRecord(payload?.state) ? payload.state : {};
      if (state.op !== 'checkpoint') return;
      settle();
      const errors = Array.isArray(state.errors) ? state.errors : [];
      if (errors.length === 0) return;
      shared.notices.emitNotice(
        'checkpoint_failed',
        `「第 ${round} 轮开始前」恢复点没打上${taskId === '' ? '' : `（任务 ${taskId}）`}：${errors.join('；')}，这一轮照常发话`,
      );
    });
    checkpointWatches.add(settle);
    cancel = shared.resources?.timer?.setTimeout?.(settle, CHECKPOINT_WATCH_TIMEOUT_MS);
  }

  /**
   * 会话的工作目录：acp-driver 发 session/env 时记一份。
   * 「回到这句之前」退文件要按它找工作副本，这里只留最近这几百个会话。
   */
  const sessionCwds = new Map();
  function rememberSessionCwd(payload) {
    const record = isRecord(payload) ? payload : {};
    const sessionId = str(record['sessionId']);
    if (sessionId === '') return;
    const cwd = str(record['cwd']);
    if (cwd === '') {
      sessionCwds.delete(sessionId);
      return;
    }
    sessionCwds.set(sessionId, cwd);
    while (sessionCwds.size > SESSION_CWD_LIMIT) {
      const oldest = sessionCwds.keys().next();
      if (oldest.done === true || typeof oldest.value !== 'string') break;
      sessionCwds.delete(oldest.value);
    }
  }

  /** 这个会话在哪干活：没收到过 session/env 就当不知道，退回文件时按不在工作副本里回。 */
  function cwdOfSession(sessionId) {
    if (sessionId === '') return '';
    return sessionCwds.get(sessionId) ?? '';
  }

  /** 等工作副本回一帧指定动作的状态；到点没回就当没等到（null），监听随手收掉。 */
  function waitWorktreesView(op, timeoutMs) {
    return new Promise((resolveWait) => {
      let finished = false;
      let stop = null;
      let timer = null;
      const settle = (view) => {
        if (finished) return;
        finished = true;
        if (typeof stop === 'function') stop();
        stop = null;
        if (timer !== null) {
          clearTimeout(timer);
          timer = null;
        }
        resolveWait(view);
      };
      stop = shared.ctx.on(shared.WORKTREES_STATE_EVENT, (payload) => {
        const view = isRecord(payload?.['state']) ? payload['state'] : null;
        if (view === null || str(view['op']) !== op) return;
        settle(view);
      });
      timer = setTimeout(() => settle(null), timeoutMs);
    });
  }

  /** 发一条工作副本命令再等它的回帧：先挂监听后发，免得回帧早到漏掉。 */
  function emitWorktreeAndWait(op, payload, timeoutMs) {
    const waiting = waitWorktreesView(op, timeoutMs);
    emitWorktree(op, payload);
    return waiting;
  }

  /** 回帧里带回来的错：拼成一句，供退回文件写进「没能退回文件：原因」。 */
  function worktreeErrorsOf(view) {
    const errors = Array.isArray(view?.['errors']) ? view['errors'] : [];
    return errors.filter((item) => typeof item === 'string' && item !== '').join('；');
  }

  /**
   * 「回到这句之前」共用的第一段：只按 messageId 到所有工作副本里找发这句之前钉住的恢复点。
   * 只查，不发预览和撤回；查到给 id、标签和打点时间，查不到给一句大白话原因。
   * 会话工作目录只在内存，重启后就没了，所以不能拿它当必经之路：先在所有副本里按消息找；
   * 找不到时会话工作目录知道又不在副本里，回「没用工作副本」，否则照 worktrees 给的原因。
   */
  async function findRestorePoint(sessionId, messageId) {
    const found = await emitWorktreeAndWait(
      'findCheckpointForMessage',
      { messageId: str(messageId) },
      RESTORE_FIND_TIMEOUT_MS,
    );
    if (found === null) {
      return { ok: false, reason: '工作副本那边没回话，没找到这句的恢复点' };
    }
    const foundProblem = worktreeErrorsOf(found);
    if (foundProblem !== '') return { ok: false, reason: foundProblem };
    const anchor = isRecord(found['checkpointForMessage']) ? found['checkpointForMessage'] : null;
    const checkpointId = anchor === null ? '' : str(anchor['id']);
    if (checkpointId === '') {
      const cwd = cwdOfSession(str(sessionId));
      const row = cwd === '' ? null : worktreeRowForCwd(cwd);
      if (cwd !== '' && row === null) {
        return { ok: false, reason: '这个对话没用工作副本，不留恢复点' };
      }
      const reason = anchor === null ? '' : str(anchor['reason']);
      return { ok: false, reason: reason === '' ? '这句之前没有恢复点' : reason };
    }
    return {
      ok: true,
      checkpointId,
      label: str(anchor['label']),
      createdAt: typeof anchor['createdAt'] === 'number' ? anchor['createdAt'] : 0,
    };
  }

  /**
   * 「回到这句之前」退文件：先共用那段找恢复点，再照现有规矩预览、
   * 过审批卡撤回到那棵树；哪一步不成把原因照实写出来，文件不动。
   */
  async function rewindWorktree(sessionId, memberId, messageId) {
    const refuse = (reason) => ({ ok: false, reason: `没能退回文件：${reason}` });
    const found = await findRestorePoint(sessionId, messageId);
    if (found.ok !== true) return refuse(found.reason);
    const checkpointId = str(found['checkpointId']);
    const label = str(found['label']);
    const createdAt = typeof found['createdAt'] === 'number' ? found['createdAt'] : 0;
    const previewView = await emitWorktreeAndWait(
      'previewUndoCheckpoint',
      { id: checkpointId, memberId: str(memberId) },
      RESTORE_FIND_TIMEOUT_MS,
    );
    if (previewView === null) return refuse('预览没回话，文件没动');
    const previewProblem = worktreeErrorsOf(previewView);
    if (previewProblem !== '') return refuse(previewProblem);
    const preview = isRecord(previewView['undoPreview']) ? previewView['undoPreview'] : null;
    if (preview === null) return refuse('这个恢复点预览不出来，文件没动');
    if (preview['blocked'] === true) {
      const blockedReason = str(preview['reason']);
      return refuse(blockedReason === '' ? '这个恢复点里有撤不回的改动' : blockedReason);
    }
    const expectedCurrentTree = str(preview['expectedCurrentTree']);
    if (expectedCurrentTree === '') return refuse('预览没给出此刻的版本，文件没动');
    const undone = await emitWorktreeAndWait(
      'undoCheckpoint',
      { id: checkpointId, expectedCurrentTree },
      RESTORE_UNDO_TIMEOUT_MS,
    );
    if (undone === null) return refuse('撤回没回话，文件没动');
    const undoProblem = worktreeErrorsOf(undone);
    if (undoProblem !== '') return refuse(undoProblem);
    const notice = str(undone['notice']);
    if (notice.startsWith('没能撤回')) {
      return refuse(notice.slice('没能撤回：'.length) || '审批没通过，文件保持原样');
    }
    return { ok: true, label, createdAt };
  }

  /** checkpoint 回帧里挑刚打上的那条：同一副本里标签相同、最新的恢复点；挑不出来取这个副本最新的。 */
  function checkpointIdFromView(view, worktreeId, label) {
    const items = Array.isArray(view?.['checkpoints']) ? view['checkpoints'] : [];
    const createdAtOf = (item) => (typeof item['createdAt'] === 'number' ? item['createdAt'] : 0);
    let sameLabel = null;
    let newest = null;
    for (const item of items) {
      if (!isRecord(item) || str(item['worktreeId']) !== worktreeId) continue;
      if (newest === null || createdAtOf(item) > createdAtOf(newest)) newest = item;
      if (label === '' || str(item['label']) !== label) continue;
      if (sameLabel === null || createdAtOf(item) > createdAtOf(sameLabel)) sameLabel = item;
    }
    const picked = sameLabel ?? newest;
    return picked === null ? '' : str(picked['id']);
  }

  /**
   * 发话前给这句话钉恢复点：会话的工作目录在工作副本里才打，不在（含会话还没起、
   * 没收到 session/env）马上回一句原因和结果帧，一条 worktrees 命令都不发。在就先回一帧 pending，
   * 再发 worktrees checkpoint（带 messageId、label）等回帧，最后按 requestId 发一帧结果。
   */
  async function checkpointForMessage(sessionId, memberId, messageId, label, requestId) {
    const rid = str(requestId);
    const emitCheckpoint = (frame) =>
      shared.stateEmit.emitState({ checkpoint: { requestId: rid, ...frame } });
    const cwd = cwdOfSession(str(sessionId));
    const row = cwd === '' ? null : worktreeRowForCwd(cwd);
    if (row === null) {
      const result = { ok: false, reason: '这个对话没用工作副本，不留恢复点' };
      emitCheckpoint(result);
      return result;
    }
    const worktreeId = str(row['id']);
    const message = str(messageId);
    const labelText = str(label);
    emitCheckpoint({ pending: true });
    const view = await emitWorktreeAndWait(
      'checkpoint',
      {
        id: worktreeId,
        messageId: message,
        memberId: str(memberId),
        label: labelText,
      },
      RESTORE_FIND_TIMEOUT_MS,
    );
    if (view === null) {
      const result = { ok: false, reason: '工作副本那边没回话，恢复点没打上' };
      emitCheckpoint(result);
      return result;
    }
    const problem = worktreeErrorsOf(view);
    if (problem !== '') {
      const result = { ok: false, reason: problem };
      emitCheckpoint(result);
      return result;
    }
    const checkpointId = checkpointIdFromView(view, worktreeId, labelText);
    if (checkpointId === '') {
      const result = { ok: false, reason: '恢复点没打上' };
      emitCheckpoint(result);
      return result;
    }
    const result = { ok: true, checkpointId };
    emitCheckpoint(result);
    return result;
  }

  /** 发话前给在工作副本里干活的成员打一个检查点；打不上不挡活，回帧说没打上再补一条通知。 */
  function checkpointBeforePrompt(config) {
    const taskId = str(config?.taskId);
    const row = worktreeRowForCwd(str(config?.cwd));
    if (taskId === '' || row === null) return;
    const worktreeTaskId = str(row['taskId']);
    if (worktreeTaskId === '') return;
    const round = nextPromptRound(taskId);
    emitWorktree('checkpoint', {
      taskId: worktreeTaskId,
      label: `第 ${round} 轮开始前`,
      memberId: str(config?.memberId),
    });
    watchCheckpointFailure(taskId, round);
  }

  /** 任务中心续聊前也打点：轮数和普通派活记在同一处，按任务接着涨。 */
  function promptCheckpoint(payload) {
    checkpointBeforePrompt({
      taskId: payload?.taskId,
      cwd: payload?.worktreePath,
      memberId: payload?.memberId,
    });
  }

  /** 插件关掉：还挂着的检查点回帧监听收掉，会话工作目录表清空，不留悬着的监听。 */
  function dispose() {
    for (const settle of [...checkpointWatches]) settle();
    sessionCwds.clear();
  }

  return {
    worktreeCwdOf,
    worktreeRowForCwd,
    emitWorktree,
    rememberSessionCwd,
    findRestorePoint,
    rewindWorktree,
    checkpointForMessage,
    checkpointBeforePrompt,
    promptCheckpoint,
    dispose,
  };
}
