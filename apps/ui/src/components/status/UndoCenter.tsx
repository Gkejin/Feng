import { useCallback, useEffect, useState } from 'react';
import {
  parseMemoryStateEvent,
  parseWorktreesStateEvent,
  type MemoryUndoItem,
  type WorktreeCheckpointItem,
  type WorktreeRecord,
  type WorktreeUndoItem,
  type WorktreeUndoPreview,
} from '@feng/contracts';
import { EMPTY_WORKSPACE_STORE, useService, useStore, WORKSPACE } from '../../host';
import { checkpointStateLabel, undoStateLabel } from './undo-copy';
import './undo-center.css';

function time(value: number): string {
  return new Date(value).toLocaleString('zh-CN');
}

function unique(values: readonly string[]): string[] {
  return [...new Set(values.filter((value) => value !== ''))].sort((left, right) =>
    left.localeCompare(right, 'zh-CN'),
  );
}

export function UndoCenter() {
  const workspace = useService(WORKSPACE);
  const data = useStore(workspace?.store ?? EMPTY_WORKSPACE_STORE);
  const [memory, setMemory] = useState<readonly MemoryUndoItem[]>([]);
  const [worktreeRows, setWorktreeRows] = useState<readonly WorktreeRecord[]>([]);
  const [worktreeUndo, setWorktreeUndo] = useState<readonly WorktreeUndoItem[]>([]);
  const [worktreeCheckpoints, setWorktreeCheckpoints] = useState<readonly WorktreeCheckpointItem[]>(
    [],
  );
  const [undoPreview, setUndoPreview] = useState<WorktreeUndoPreview | null>(null);
  const [selectedUndo, setSelectedUndo] = useState('');
  const [taskFilter, setTaskFilter] = useState('');
  const [memberFilter, setMemberFilter] = useState('');
  const [fromFilter, setFromFilter] = useState('');
  const [toFilter, setToFilter] = useState('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState('');

  // 还没读回来时不说「没有」；读的时候刷新按钮先灰掉，免得连点重复读。
  const [refreshing, setRefreshing] = useState(false);
  const [loaded, setLoaded] = useState(false);

  const refresh = useCallback(async (): Promise<void> => {
    setError('');
    setRefreshing(true);
    try {
      await window.fengApp.memoryCommand({ op: 'undoHistory' });
    } catch {
      setError('记忆撤回清单没读到，请稍后重试');
    }
    try {
      await window.fengApp.worktreesCommand({ op: 'undoHistory' });
    } catch {
      setError('工作副本的撤回清单没读到，请稍后重试');
    }
    setRefreshing(false);
    setLoaded(true);
  }, []);

  useEffect(() => {
    const off = window.fengApp.onPluginEvent((event) => {
      const parsedMemory = parseMemoryStateEvent(event);
      if (parsedMemory?.state.undoHistory !== undefined) {
        setMemory(parsedMemory.state.undoHistory);
      }
      const parsedWorktrees = parseWorktreesStateEvent(event);
      if (parsedWorktrees !== null) {
        setWorktreeRows(parsedWorktrees.state.rows);
        if (parsedWorktrees.state.undoHistory !== undefined) {
          setWorktreeUndo(parsedWorktrees.state.undoHistory);
        }
        if (parsedWorktrees.state.checkpoints !== undefined) {
          setWorktreeCheckpoints(parsedWorktrees.state.checkpoints);
        }
        if (parsedWorktrees.state.undoPreview !== undefined) {
          setUndoPreview(parsedWorktrees.state.undoPreview);
        }
        if (parsedWorktrees.state.errors.length > 0) {
          setError(`工作副本操作没成：${parsedWorktrees.state.errors.join('；')}`);
        }
        if (parsedWorktrees.state.notice !== undefined && parsedWorktrees.state.notice !== '') {
          setNotice(parsedWorktrees.state.notice);
        }
      }
    });
    void refresh();
    return off;
  }, [refresh]);

  const undoMemory = async (item: MemoryUndoItem): Promise<void> => {
    setBusy(item.blockId);
    setError('');
    try {
      await window.fengApp.memoryCommand({
        op: 'undo',
        blockId: item.blockId,
        expectedVersion: item.version,
        actor: 'undo-center',
        requestId: `undo-center-${Date.now()}`,
      });
      await refresh();
    } catch {
      setError('这条记忆没撤成，可能已被别人改过');
    } finally {
      setBusy('');
    }
  };

  const undoWorktree = async (item: WorktreeUndoItem): Promise<void> => {
    setBusy(item.id);
    setError('');
    setNotice('');
    try {
      await window.fengApp.worktreesCommand({ op: 'undoWrite', id: item.id });
      setNotice('撤销请求已送出；危险档要等任务清单批准后才真正执行');
      await refresh();
    } catch {
      setError('这条工作副本的改动没撤回成功，请重试');
    } finally {
      setBusy('');
    }
  };

  const previewCheckpoint = async (item: WorktreeCheckpointItem): Promise<void> => {
    setBusy(`preview:${item.id}`);
    setError('');
    setNotice('');
    setUndoPreview(null);
    try {
      await window.fengApp.worktreesCommand({ op: 'previewUndoCheckpoint', id: item.id });
    } catch {
      setError('恢复点预览没读到，请重试');
    } finally {
      setBusy('');
    }
  };

  const undoCheckpoint = async (preview: WorktreeUndoPreview): Promise<void> => {
    setBusy(preview.checkpointId);
    setError('');
    setNotice('');
    try {
      await window.fengApp.worktreesCommand({
        op: 'undoCheckpoint',
        id: preview.checkpointId,
        expectedCurrentTree: preview.expectedCurrentTree,
      });
      setNotice('撤销请求已送出；危险档要等任务清单批准后才真正执行');
      setUndoPreview(null);
      await refresh();
    } catch {
      setError('没能回到这个恢复点，请重试');
    } finally {
      setBusy('');
    }
  };

  const restoreSession = async (sessionId: string, title: string): Promise<void> => {
    setBusy(sessionId);
    setError('');
    try {
      await window.fengApp.groupsCommand({ op: 'restoreSession', sessionId });
      setError(`已恢复「${title}」`);
    } catch {
      setError(`「${title}」没恢复成，请重试`);
    } finally {
      setBusy('');
    }
  };

  const archived = data.sessions.filter((session) => session.archived);
  const now = Date.now();
  const fromTime = fromFilter === '' ? 0 : new Date(fromFilter).getTime();
  const toTime = toFilter === '' ? Number.POSITIVE_INFINITY : new Date(toFilter).getTime();
  const matches = (item: {
    readonly taskId: string;
    readonly memberId: string;
    readonly createdAt: number;
  }): boolean =>
    (taskFilter === '' || item.taskId === taskFilter) &&
    (memberFilter === '' || item.memberId === memberFilter) &&
    item.createdAt >= fromTime &&
    item.createdAt <= toTime;
  const filteredUndo = worktreeUndo.filter(matches);
  const filteredCheckpoints = worktreeCheckpoints.filter(matches);
  const taskOptions = unique([
    ...worktreeRows.map((row) => row.taskId),
    ...worktreeUndo.map((item) => item.taskId),
    ...worktreeCheckpoints.map((item) => item.taskId),
  ]);
  const memberOptions = unique([
    ...worktreeRows.map((row) => row.memberId),
    ...worktreeUndo.map((item) => item.memberId),
    ...worktreeCheckpoints.map((item) => item.memberId),
  ]);
  const undoable = (item: WorktreeUndoItem): boolean =>
    item.undoable !== false &&
    item.state === 'available' &&
    now < item.deadline &&
    worktreeRows.some((row) => row.id === item.worktreeId && row.status === 'active');
  const checkpointUndoable = (item: WorktreeCheckpointItem): boolean =>
    item.state === 'available' &&
    now < item.deadline &&
    worktreeRows.some((row) => row.id === item.worktreeId && row.status === 'active');

  return (
    <section className="undo-center" data-testid="undo-center">
      <div className="undo-toolbar">
        <p>这里列出工作副本的操作和恢复点；已过期、有改动重叠或无法撤回的操作不会强行执行。</p>
        <button className="ctl" type="button" disabled={refreshing} onClick={() => void refresh()}>
          {refreshing ? '正在刷新…' : '刷新'}
        </button>
      </div>
      {error !== '' ? (
        <p className="undo-error" role="alert">
          {error}
        </p>
      ) : null}
      {notice !== '' ? (
        <p className="undo-notice" role="status">
          {notice}
        </p>
      ) : null}
      <div className="undo-filters" aria-label="撤回记录筛选">
        <label>
          任务
          <select
            data-testid="undo-filter-task"
            value={taskFilter}
            onChange={(event) => setTaskFilter(event.target.value)}
          >
            <option value="">全部任务</option>
            {taskOptions.map((taskId) => (
              <option key={taskId} value={taskId}>
                {taskId}
              </option>
            ))}
          </select>
        </label>
        <label>
          成员
          <select
            data-testid="undo-filter-member"
            value={memberFilter}
            onChange={(event) => setMemberFilter(event.target.value)}
          >
            <option value="">全部成员</option>
            {memberOptions.map((memberId) => (
              <option key={memberId} value={memberId}>
                {memberId}
              </option>
            ))}
          </select>
        </label>
        <label>
          从
          <input
            type="datetime-local"
            data-testid="undo-filter-from"
            value={fromFilter}
            onChange={(event) => setFromFilter(event.target.value)}
          />
        </label>
        <label>
          到
          <input
            type="datetime-local"
            data-testid="undo-filter-to"
            value={toFilter}
            onChange={(event) => setToFilter(event.target.value)}
          />
        </label>
      </div>
      <h3>工作副本动作</h3>
      {filteredUndo.length === 0 ? (
        <p className="undo-empty">{loaded ? '没有符合筛选条件的工作副本操作。' : '正在读…'}</p>
      ) : null}
      <ul className="undo-list worktree-undo-list">
        {filteredUndo.map((item) => {
          const expired = item.state === 'available' && now >= item.deadline;
          const canUndo = undoable(item);
          return (
            <li
              key={item.id}
              data-testid="worktree-undo-item"
              data-state={item.state}
              data-can-undo={canUndo ? 'yes' : 'no'}
            >
              <div className="undo-item-body">
                <strong>{item.label}</strong>
                <span>
                  {item.memberId} · 任务 {item.taskId} · {item.tool ?? 'worktree-write'} ·{' '}
                  {time(item.createdAt)}
                </span>
                <p>
                  对象：{item.relativePath}（{item.path}）
                </p>
                <p>影响：{item.impact}</p>
                {item.kind === 'external' ? null : (
                  <>
                    <p className="undo-preview">
                      写入前：{item.beforePreview === '' ? '没有这个文件' : item.beforePreview}
                    </p>
                    <p className="undo-preview">写入后：{item.afterPreview}</p>
                  </>
                )}
                <span className={canUndo ? 'undo-risk' : 'undo-muted'}>
                  {undoStateLabel(item, expired)}
                  {canUndo ? ` · 撤销截止 ${time(item.deadline)}` : ''}
                </span>
              </div>
              <div className="undo-actions">
                {canUndo ? (
                  <>
                    <button
                      className="ctl"
                      type="button"
                      aria-pressed={selectedUndo === item.id}
                      onClick={() => setSelectedUndo(item.id)}
                    >
                      选中
                    </button>
                    <button
                      className="ctl"
                      type="button"
                      data-testid="worktree-undo-run"
                      disabled={selectedUndo !== item.id || busy !== ''}
                      onClick={() => void undoWorktree(item)}
                    >
                      {busy === item.id ? '正在撤回…' : '撤销（需审批）'}
                    </button>
                  </>
                ) : (
                  <span className="undo-muted">不从这里回滚</span>
                )}
              </div>
            </li>
          );
        })}
      </ul>
      <h3>恢复点</h3>
      <p className="undo-empty">选一个点预览；确认后会把该点之后的步骤一起撤回去。</p>
      {filteredCheckpoints.length === 0 ? (
        <p className="undo-empty">{loaded ? '没有符合筛选条件的恢复点。' : '正在读…'}</p>
      ) : null}
      <ul className="undo-list worktree-checkpoint-list" data-testid="worktree-checkpoint-list">
        {filteredCheckpoints.map((item) => {
          const expired = item.state === 'available' && now >= item.deadline;
          const canUndo = checkpointUndoable(item);
          return (
            <li
              key={item.id}
              data-testid="worktree-checkpoint-item"
              data-state={item.state}
              data-can-undo={canUndo ? 'yes' : 'no'}
            >
              <div className="undo-item-body">
                <strong>{item.label}</strong>
                <span>
                  {item.memberId} · 任务 {item.taskId} · {item.tool} · {time(item.createdAt)}
                </span>
                <span className={canUndo ? 'undo-risk' : 'undo-muted'}>
                  {checkpointStateLabel(item, expired)}
                </span>
              </div>
              <div className="undo-actions">
                <button
                  className="ctl"
                  type="button"
                  data-testid="worktree-checkpoint-preview"
                  disabled={!canUndo || busy !== ''}
                  onClick={() => void previewCheckpoint(item)}
                >
                  {busy === `preview:${item.id}` ? '预览中…' : '预览回到这里'}
                </button>
              </div>
            </li>
          );
        })}
      </ul>
      {undoPreview !== null ? (
        <section className="undo-checkpoint-preview" data-testid="worktree-undo-preview">
          <h4>回到这个恢复点会撤回这些文件的改动</h4>
          <p>
            {undoPreview.label} · {undoPreview.memberId} · 任务 {undoPreview.taskId}
          </p>
          {undoPreview.blocked ? (
            <p className="undo-error" role="alert">
              不可撤回：{undoPreview.reason}
            </p>
          ) : (
            <>
              {undoPreview.files.length === 0 ? (
                <p className="undo-empty">没有文件变化。</p>
              ) : (
                <ul className="undo-preview-files">
                  {undoPreview.files.map((file) => (
                    <li key={file}>{file}</li>
                  ))}
                </ul>
              )}
              <p>
                {undoPreview.requiresApproval ? '需要审批确认后才会恢复文件。' : '不需要审批。'}
              </p>
              <button
                className="ctl"
                type="button"
                data-testid="worktree-checkpoint-run"
                disabled={busy !== '' || undoPreview.blocked}
                onClick={() => void undoCheckpoint(undoPreview)}
              >
                {busy === undoPreview.checkpointId ? '正在撤回…' : '确认回到恢复点（要你批准）'}
              </button>
            </>
          )}
        </section>
      ) : null}
      <h3>记忆撤回</h3>
      {memory.length === 0 ? <p className="undo-empty">没有可撤回的记忆改动。</p> : null}
      <ul className="undo-list">
        {memory.map((item) => (
          <li key={item.blockId}>
            <div>
              <strong>{item.label}</strong>
              <span>
                {item.actor} · {time(item.createdAt)}
              </span>
              <p>{item.afterText === '' ? '清空内容' : item.afterText.slice(0, 120)}</p>
            </div>
            <button
              className="ctl"
              type="button"
              disabled={busy !== ''}
              onClick={() => void undoMemory(item)}
            >
              {busy === item.blockId ? '撤回中…' : '回到上一版'}
            </button>
          </li>
        ))}
      </ul>
      <h3>归档对话恢复</h3>
      {archived.length === 0 ? <p className="undo-empty">没有已归档对话。</p> : null}
      <ul className="undo-list">
        {archived.map((session) => (
          <li key={session.id}>
            <div>
              <strong>{session.title}</strong>
              <span>{time(session.archivedAt ?? session.updatedAt)}</span>
            </div>
            <button
              className="ctl"
              type="button"
              disabled={busy !== ''}
              onClick={() => void restoreSession(session.id, session.title)}
            >
              {busy === session.id ? '恢复中…' : '恢复对话'}
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}
