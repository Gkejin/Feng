/**
 * 随手记整页：页名在宿主页头；顶上一行写一条、按状态、项目和关键词筛；每条看正文、时间、当时窗口和截图缩略图，
 * 单条能编辑、归档；勾选几条后底部浮出操作条：复制脱敏汇总、转任务草稿、批量归档，归档里能彻底删除。
 * 空、加载中、出错、长内容四种状态都画全；对话框用宿主 Dialog，焦点圈在框里，关上回到打开它的按钮。
 */
import { Dialog, Icon, NoticeBar, useHost, type PluginHost } from '@host';
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { QuickMemoOp } from '@feng/contracts';
import {
  ask,
  changesList,
  countsOf,
  EMPTY_COUNTS,
  entriesOf,
  NO_PROJECTS,
  projectsOf,
  STATE_EVENT,
  type MemoEntry,
  type MemoStatus,
  type ProjectChoices,
  type StatusCounts,
} from './api';
import {
  bulkActionsOf,
  emptyText,
  keepVisible,
  mergeNewestFirst,
  needTrashBeforePurge,
  statusesOfTab,
  tabCount,
  previewOf,
  projectOptions,
  removedText,
  rowStatusAction,
  selectedInOrder,
  sourceText,
  STATUS_LABELS,
  STATUS_TABS,
  timeText,
  toggled,
  toggledAll,
  type BulkAction,
} from './model';

type Phase = 'loading' | 'ready' | 'error';

interface Notice {
  readonly text: string;
  readonly tone: 'neutral' | 'danger' | 'warning';
}

type OpenDialog =
  | { readonly kind: 'summary'; readonly ids: readonly string[] }
  | { readonly kind: 'task'; readonly ids: readonly string[] }
  | { readonly kind: 'purge'; readonly ids: readonly string[] }
  | null;

/**
 * 缩略图读回来的图在这一页里记着，翻页签、刷新列表不重读。
 * 最多记 THUMB_CACHE_LIMIT 张，超了丢最久没看的；整页关掉就清空，不常驻渲染进程。
 */
const THUMB_CACHE_LIMIT = 60;
const thumbCache = new Map<string, string>();

function cachedThumb(path: string): string {
  const hit = thumbCache.get(path);
  if (hit === undefined) return '';
  // 看过一次挪到最新：Map 按放进去的先后排，删了再放就排到最后。
  thumbCache.delete(path);
  thumbCache.set(path, hit);
  return hit;
}

function rememberThumb(path: string, dataUrl: string): void {
  thumbCache.delete(path);
  thumbCache.set(path, dataUrl);
  while (thumbCache.size > THUMB_CACHE_LIMIT) {
    const oldest = thumbCache.keys().next().value;
    if (oldest === undefined) break;
    thumbCache.delete(oldest);
  }
}

function Thumb({ host, path }: { host: PluginHost; path: string }) {
  const [src, setSrc] = useState(() => cachedThumb(path));
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (src !== '') return undefined;
    let alive = true;
    void ask(host, 'memo.asset', { path }).then((reply) => {
      if (!alive) return;
      const dataUrl = reply.ok ? reply.fields['dataUrl'] : undefined;
      if (typeof dataUrl === 'string' && dataUrl.startsWith('data:image/')) {
        rememberThumb(path, dataUrl);
        setSrc(dataUrl);
      } else {
        setFailed(true);
      }
    });
    return () => {
      alive = false;
    };
  }, [host, path, src]);
  if (failed) {
    return (
      <span className="qm-thumb is-missing" title="这张图找不到了">
        <Icon name="photo" small />
      </span>
    );
  }
  if (src === '') return <span className="qm-thumb is-loading" aria-label="图片读取中" />;
  return <img className="qm-thumb" src={src} alt="随手记附带的截图" />;
}

function ProjectField({
  id,
  value,
  onChange,
  options,
  label,
}: {
  id: string;
  value: string;
  onChange: (value: string) => void;
  options: readonly string[];
  label: string;
}) {
  return (
    <>
      <input
        className="field-input qm-project-input"
        list={`${id}-list`}
        value={value}
        maxLength={40}
        placeholder="项目标签（可不填）"
        aria-label={label}
        onChange={(event) => onChange(event.target.value)}
      />
      <datalist id={`${id}-list`}>
        {options.map((name) => (
          <option key={name} value={name} />
        ))}
      </datalist>
    </>
  );
}

function Composer({
  host,
  options,
  onSaved,
}: {
  host: PluginHost;
  options: readonly string[];
  onSaved: (notice: Notice) => void;
}) {
  const [text, setText] = useState('');
  const [project, setProject] = useState('');
  const [busy, setBusy] = useState(false);
  const save = async (): Promise<void> => {
    if (text.trim() === '' || busy) return;
    setBusy(true);
    const reply = await ask(host, 'memo.add', { text, project, via: 'page' });
    setBusy(false);
    if (reply.ok) {
      setText('');
      onSaved({ text: '记下了', tone: 'neutral' });
    } else {
      onSaved({ text: `没记下：${reply.error}`, tone: 'danger' });
    }
  };
  return (
    <form
      className="qm-composer"
      onSubmit={(event) => {
        event.preventDefault();
        void save();
      }}
    >
      <textarea
        className="field-input qm-composer-text"
        value={text}
        rows={1}
        placeholder="记一笔，Ctrl+Enter 保存"
        aria-label="新随手记"
        onChange={(event) => setText(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
            event.preventDefault();
            void save();
          }
        }}
      />
      <ProjectField
        id="qm-new-project"
        value={project}
        onChange={setProject}
        options={options}
        label="新随手记的项目标签"
      />
      <button className="btn btn-primary" type="submit" disabled={busy || text.trim() === ''}>
        {busy ? '记下中…' : '记下'}
      </button>
    </form>
  );
}

function EntryRow({
  host,
  entry,
  checked,
  onToggle,
  options,
  onChanged,
  onNotice,
}: {
  host: PluginHost;
  entry: MemoEntry;
  checked: boolean;
  onToggle: () => void;
  options: readonly string[];
  onChanged: () => void;
  onNotice: (notice: Notice) => void;
}) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(entry.text);
  const [project, setProject] = useState(entry.project);
  const [expanded, setExpanded] = useState(false);
  const [busy, setBusy] = useState(false);
  const preview = previewOf(entry.text);
  const source = sourceText(entry);
  const statusAction = rowStatusAction(entry.status);

  const run = async (
    op: QuickMemoOp,
    fields: Record<string, unknown>,
    done: string,
  ): Promise<void> => {
    setBusy(true);
    const reply = await ask(host, op, fields);
    setBusy(false);
    if (!reply.ok) {
      onNotice({ text: reply.error, tone: 'danger' });
      return;
    }
    if (op === 'memo.update') setEditing(false);
    onNotice({ text: done, tone: 'neutral' });
    onChanged();
  };

  const startEdit = (): void => {
    setDraft(entry.text);
    setProject(entry.project);
    setEditing(true);
  };

  return (
    <li className="qm-row" data-checked={checked ? 'true' : undefined}>
      <label className="qm-row-check">
        <input type="checkbox" checked={checked} onChange={onToggle} />
        <span className="qm-sr-only">选中这条</span>
      </label>
      <div className="qm-row-body">
        {editing ? (
          <form
            className="qm-edit"
            onSubmit={(event) => {
              event.preventDefault();
              void run('memo.update', { id: entry.id, text: draft, project }, '改好了');
            }}
          >
            <textarea
              className="field-input qm-edit-text"
              value={draft}
              rows={Math.min(10, Math.max(3, draft.split('\n').length))}
              aria-label="编辑这条随手记"
              onChange={(event) => setDraft(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Escape') {
                  event.preventDefault();
                  setEditing(false);
                }
                // Ctrl+Enter 和 Ctrl+S 都保存（走查 84：和记忆页便签一样按 Ctrl+S 存）。
                const save =
                  (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) ||
                  ((event.key === 's' || event.key === 'S') &&
                    (event.ctrlKey || event.metaKey) &&
                    !event.shiftKey &&
                    !event.altKey);
                if (save) {
                  event.preventDefault();
                  void run('memo.update', { id: entry.id, text: draft, project }, '改好了');
                }
              }}
            />
            <div className="qm-edit-row">
              <ProjectField
                id={`qm-edit-${entry.id}`}
                value={project}
                onChange={setProject}
                options={options}
                label="这条的项目标签"
              />
              <button className="btn btn-primary" type="submit" disabled={busy}>
                保存
              </button>
              <button className="btn" type="button" onClick={() => setEditing(false)}>
                取消
              </button>
            </div>
          </form>
        ) : (
          <>
            {/* 点正文直接改（走查 84），不用先找「编辑」按钮；以前移入回收站的（trashed）不能改。 */}
            {entry.status === 'trashed' ? (
              <p className="qm-row-text">{expanded ? entry.text : preview.text}</p>
            ) : (
              <button
                type="button"
                className="qm-row-text qm-row-text-edit"
                aria-label="改这条随手记"
                disabled={busy}
                onClick={startEdit}
              >
                {expanded ? entry.text : preview.text}
              </button>
            )}
            {preview.clipped ? (
              <button
                className="link-btn qm-more"
                type="button"
                onClick={() => setExpanded(!expanded)}
              >
                {expanded ? '收起' : '展开全文'}
              </button>
            ) : null}
          </>
        )}
        <div className="qm-row-meta">
          <span className="qm-time">{timeText(entry.createdAt)}</span>
          {entry.project === '' ? null : <span className="qm-tag">{entry.project}</span>}
          {source === '' ? null : (
            <span className="qm-source" title={source}>
              来自 {source}
            </span>
          )}
        </div>
        {entry.attachments.length === 0 ? null : (
          <div className="qm-thumbs">
            {entry.attachments.map((path) => (
              <Thumb key={path} host={host} path={path} />
            ))}
          </div>
        )}
      </div>
      {editing ? null : (
        <div className="qm-row-actions">
          <button
            className="btn"
            type="button"
            disabled={busy}
            onClick={() =>
              void run(
                'memo.setStatus',
                { ids: [entry.id], status: statusAction.to },
                `已${statusAction.label}`,
              )
            }
          >
            {statusAction.label}
          </button>
        </div>
      )}
    </li>
  );
}

async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

function SummaryDialog({
  host,
  ids,
  onClose,
}: {
  host: PluginHost;
  ids: readonly string[];
  onClose: (notice: Notice | null, changed: boolean) => void;
}) {
  const [text, setText] = useState('');
  const [removed, setRemoved] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(true);
  useEffect(() => {
    let alive = true;
    void ask(host, 'memo.summary', { ids }).then((reply) => {
      if (!alive) return;
      setBusy(false);
      if (!reply.ok) {
        setError(reply.error);
        return;
      }
      setText(typeof reply.fields['text'] === 'string' ? reply.fields['text'] : '');
      const counts = reply.fields['removed'];
      setRemoved(
        typeof counts === 'object' && counts !== null
          ? removedText(counts as Record<string, number>)
          : '',
      );
    });
    return () => {
      alive = false;
    };
  }, [host, ids]);

  const copy = async (markDispatched: boolean): Promise<void> => {
    if (!(await copyText(text))) {
      setError('没能写进剪贴板，选中文字手动复制');
      return;
    }
    if (!markDispatched) {
      onClose({ text: `已复制 ${String(ids.length)} 条脱敏汇总`, tone: 'neutral' }, false);
      return;
    }
    const reply = await ask(host, 'memo.setStatus', { ids, status: 'dispatched' });
    onClose(
      reply.ok
        ? { text: `已复制 ${String(ids.length)} 条脱敏汇总，并标为已派活`, tone: 'neutral' }
        : { text: `已复制，但没标上已派活：${reply.error}`, tone: 'warning' },
      reply.ok,
    );
  };

  return (
    <Dialog.Root open onOpenChange={(next) => (next ? undefined : onClose(null, false))}>
      <Dialog.Portal>
        <Dialog.Overlay className="dialog-overlay" />
        <Dialog.Content className="dialog qm-dialog" aria-describedby={undefined}>
          <Dialog.Title className="dialog-title">脱敏汇总</Dialog.Title>
          {busy ? (
            <p className="qm-dialog-note" role="status">
              正在整理…
            </p>
          ) : null}
          {error === '' ? null : (
            <p className="field-error" role="alert">
              {error}
            </p>
          )}
          {busy || text === '' ? null : (
            <>
              <p className="qm-dialog-note">
                {removed === ''
                  ? '截图、本机路径和窗口标题都不会带上'
                  : `${removed}；截图、本机路径和窗口标题都不会带上`}
              </p>
              <textarea
                className="field-input qm-dialog-text"
                value={text}
                readOnly
                rows={Math.min(14, Math.max(4, text.split('\n').length))}
                aria-label="脱敏汇总内容"
              />
            </>
          )}
          <div className="dialog-actions">
            <button className="btn" type="button" onClick={() => onClose(null, false)}>
              关闭
            </button>
            <button
              className="btn"
              type="button"
              disabled={busy || text === ''}
              onClick={() => void copy(false)}
            >
              只复制
            </button>
            <button
              className="btn btn-primary"
              type="button"
              disabled={busy || text === ''}
              onClick={() => void copy(true)}
            >
              复制并标为已派活
            </button>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

function TaskDialog({
  host,
  ids,
  onClose,
}: {
  host: PluginHost;
  ids: readonly string[];
  onClose: (notice: Notice | null, changed: boolean) => void;
}) {
  const [title, setTitle] = useState('');
  const [goal, setGoal] = useState('');
  const [centerAvailable, setCenterAvailable] = useState(false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(true);
  useEffect(() => {
    let alive = true;
    void ask(host, 'memo.taskDraft', { ids }).then((reply) => {
      if (!alive) return;
      setBusy(false);
      if (!reply.ok) {
        setError(reply.error);
        return;
      }
      setTitle(typeof reply.fields['title'] === 'string' ? reply.fields['title'] : '');
      setGoal(typeof reply.fields['goal'] === 'string' ? reply.fields['goal'] : '');
      setCenterAvailable(reply.fields['taskCenterAvailable'] === true);
    });
    return () => {
      alive = false;
    };
  }, [host, ids]);

  const copy = async (): Promise<void> => {
    if (!(await copyText(`${title.trim()}\n\n${goal.trim()}`))) {
      setError('没能写进剪贴板，选中文字手动复制');
      return;
    }
    const reply = await ask(host, 'memo.setStatus', { ids, status: 'dispatched' });
    onClose(
      reply.ok
        ? { text: '任务草稿已复制，这几条标为已派活', tone: 'neutral' }
        : { text: `草稿已复制，但没标上已派活：${reply.error}`, tone: 'warning' },
      reply.ok,
    );
  };

  const publish = async (): Promise<void> => {
    setBusy(true);
    const reply = await ask(host, 'memo.taskDraft', { ids, publish: true, title, goal });
    setBusy(false);
    if (!reply.ok) {
      setError(reply.error);
      return;
    }
    // 发出去了但没标上已派活：照实说还差哪步，别让人以为没发、再发一件。
    const warning = reply.fields['warning'];
    onClose(
      typeof warning === 'string' && warning !== ''
        ? { text: warning, tone: 'warning' }
        : { text: '已发到任务中心，这几条标为已派活', tone: 'neutral' },
      true,
    );
  };

  const titleChars = [...title.trim()].length;

  return (
    <Dialog.Root open onOpenChange={(next) => (next || busy ? undefined : onClose(null, false))}>
      <Dialog.Portal>
        <Dialog.Overlay className="dialog-overlay" />
        <Dialog.Content className="dialog qm-dialog" aria-describedby={undefined}>
          <Dialog.Title className="dialog-title">转成任务草稿</Dialog.Title>
          {busy && title === '' ? (
            <p className="qm-dialog-note" role="status">
              正在整理…
            </p>
          ) : null}
          {error === '' ? null : (
            <p className="field-error" role="alert">
              {error}
            </p>
          )}
          {title === '' && goal === '' ? null : (
            <>
              <label className="field">
                <span className="field-label">标题</span>
                <input
                  className="field-input"
                  value={title}
                  maxLength={120}
                  onChange={(event) => setTitle(event.target.value)}
                />
                <span className="field-hint">{`${String(titleChars)} / 120 字`}</span>
              </label>
              <label className="field">
                <span className="field-label">补充说明</span>
                <textarea
                  className="field-input qm-dialog-text"
                  value={goal}
                  rows={Math.min(12, Math.max(4, goal.split('\n').length))}
                  onChange={(event) => setGoal(event.target.value)}
                />
              </label>
              <p className="qm-dialog-note">
                {centerAvailable
                  ? '可以直接发到任务中心，也可以先复制草稿'
                  : '任务中心没开，先复制草稿，到别处粘贴发出'}
              </p>
            </>
          )}
          <div className="dialog-actions">
            <button
              className="btn"
              type="button"
              disabled={busy && title !== ''}
              onClick={() => onClose(null, false)}
            >
              取消
            </button>
            <button
              className={centerAvailable ? 'btn' : 'btn btn-primary'}
              type="button"
              disabled={busy || title.trim() === ''}
              onClick={() => void copy()}
            >
              复制草稿
            </button>
            {centerAvailable ? (
              <button
                className="btn btn-primary"
                type="button"
                disabled={busy || title.trim() === ''}
                onClick={() => void publish()}
              >
                发到任务中心
              </button>
            ) : null}
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

function PurgeDialog({
  count,
  onConfirm,
  onCancel,
}: {
  count: number;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  return (
    <Dialog.Root open onOpenChange={(next) => (next ? undefined : onCancel())}>
      <Dialog.Portal>
        <Dialog.Overlay className="dialog-overlay" />
        <Dialog.Content className="dialog qm-dialog" aria-describedby={undefined}>
          <Dialog.Title className="dialog-title">{`彻底删除 ${String(count)} 条？`}</Dialog.Title>
          <p className="qm-dialog-note">删掉后在随手记里找不回来；附带的截图送进系统回收站。</p>
          <div className="dialog-actions">
            <button className="btn" type="button" onClick={onCancel}>
              取消
            </button>
            <button className="btn btn-danger" type="button" onClick={onConfirm}>
              彻底删除
            </button>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

const BULK_LABELS: Readonly<Record<BulkAction, string>> = {
  summary: '复制脱敏汇总',
  task: '转任务草稿',
  archive: '归档',
  restore: '放回待处理',
  purge: '彻底删除',
};

export function QuickMemoPage() {
  const host = useHost();
  // 整页关掉就把缩略图缓存清了，下次打开重新读（读的是外壳另存的小图，很快）。
  useEffect(() => () => thumbCache.clear(), []);
  const [status, setStatus] = useState<MemoStatus>('pending');
  const [projectFilter, setProjectFilter] = useState('');
  const [query, setQuery] = useState('');
  const [entries, setEntries] = useState<readonly MemoEntry[]>([]);
  const [counts, setCounts] = useState<StatusCounts>(EMPTY_COUNTS);
  const [choices, setChoices] = useState<ProjectChoices>(NO_PROJECTS);
  const [phase, setPhase] = useState<Phase>('loading');
  const [loadError, setLoadError] = useState('');
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const [notice, setNotice] = useState<Notice | null>(null);
  const [dialog, setDialog] = useState<OpenDialog>(null);
  const [bulkBusy, setBulkBusy] = useState(false);
  const loadSeq = useRef(0);

  const load = useCallback(async (): Promise<void> => {
    loadSeq.current += 1;
    const seq = loadSeq.current;
    // 归档页签要两种状态（以前的「已归档」和「回收站」），各要一份再并起来。
    const [projects, ...lists] = await Promise.all([
      ask(host, 'memo.projects'),
      ...statusesOfTab(status).map((one) =>
        ask(host, 'memo.list', { status: one, project: projectFilter, query }),
      ),
    ]);
    if (seq !== loadSeq.current) return;
    const failed = lists.find((reply) => !reply.ok);
    if (failed !== undefined && !failed.ok) {
      setLoadError(failed.error);
      setPhase('error');
      return;
    }
    const next = mergeNewestFirst(
      lists.map((reply) => (reply.ok ? entriesOf(reply.fields['entries']) : [])),
    );
    setEntries(next);
    const first = lists[0];
    if (first?.ok === true) setCounts(countsOf(first.fields['counts']));
    setSelected((current) => keepVisible(current, next));
    if (projects.ok) setChoices(projectsOf(projects.fields));
    setLoadError('');
    setPhase('ready');
  }, [host, status, projectFilter, query]);

  useEffect(() => {
    const timer = setTimeout(() => void load(), query === '' ? 0 : 200);
    return () => clearTimeout(timer);
  }, [load, query]);

  // 速记小窗或别的窗口改了列表：成功的改动回执一到就重读；断线重连后也重读一遍。
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const later = (): void => {
      clearTimeout(timer);
      timer = setTimeout(() => void load(), 150);
    };
    const stopEvents = host.events.on(STATE_EVENT, (event) => {
      if (changesList(event)) later();
    });
    const stopConnection = host.connection.on((connected) => {
      if (connected) later();
    });
    return () => {
      clearTimeout(timer);
      stopEvents();
      stopConnection();
    };
  }, [host, load]);

  const options = useMemo(() => projectOptions(choices), [choices]);
  const filterOptions = useMemo(() => {
    const names = [...options];
    if (projectFilter !== '' && !names.includes(projectFilter)) names.unshift(projectFilter);
    return names;
  }, [options, projectFilter]);
  const filtering = projectFilter !== '' || query.trim() !== '';
  const picked = selectedInOrder(entries, selected);
  const allChecked = entries.length > 0 && entries.every((entry) => selected.has(entry.id));

  const bulk = async (action: BulkAction): Promise<void> => {
    if (picked.length === 0) return;
    if (action === 'summary' || action === 'task' || action === 'purge') {
      setDialog({ kind: action, ids: picked });
      return;
    }
    const to: MemoStatus = action === 'archive' ? 'archived' : 'pending';
    setBulkBusy(true);
    const reply = await ask(host, 'memo.setStatus', { ids: picked, status: to });
    setBulkBusy(false);
    setNotice(
      reply.ok
        ? { text: `${String(picked.length)} 条已${BULK_LABELS[action]}`, tone: 'neutral' }
        : { text: reply.error, tone: 'danger' },
    );
    if (reply.ok) {
      setSelected(new Set());
      void load();
    }
  };

  const purge = async (ids: readonly string[]): Promise<void> => {
    setDialog(null);
    setBulkBusy(true);
    // 后端只彻底删 trashed 的：归档页签里以前点「归档」的先挪过去，删除语义和以前一样。
    const archivedOnly = needTrashBeforePurge(entries, ids);
    if (archivedOnly.length > 0) {
      const moved = await ask(host, 'memo.setStatus', { ids: archivedOnly, status: 'trashed' });
      if (!moved.ok) {
        setBulkBusy(false);
        setNotice({ text: moved.error, tone: 'danger' });
        return;
      }
    }
    const reply = await ask(host, 'memo.purge', { ids });
    setBulkBusy(false);
    setNotice(
      reply.ok
        ? { text: `已彻底删除 ${String(ids.length)} 条`, tone: 'neutral' }
        : { text: reply.error, tone: 'danger' },
    );
    if (reply.ok) {
      setSelected(new Set());
      void load();
    }
  };

  const closeDialog = (next: Notice | null, changed: boolean): void => {
    setDialog(null);
    if (next !== null) setNotice(next);
    if (changed) {
      setSelected(new Set());
      void load();
    }
  };

  let body: ReactNode;
  if (phase === 'loading') {
    body = (
      <p className="qm-state" role="status">
        正在读随手记…
      </p>
    );
  } else if (phase === 'error') {
    body = (
      <NoticeBar
        tone="danger"
        role="alert"
        text={`随手记没读出来：${loadError}`}
        retry={() => {
          setPhase('loading');
          void load();
        }}
      />
    );
  } else if (entries.length === 0) {
    body = <p className="qm-state">{emptyText(status, filtering)}</p>;
  } else {
    body = (
      <ul className="qm-list" aria-label={`${STATUS_LABELS[status]}的随手记`}>
        {entries.map((entry) => (
          <EntryRow
            key={entry.id}
            host={host}
            entry={entry}
            checked={selected.has(entry.id)}
            onToggle={() => setSelected((current) => toggled(current, entry.id))}
            options={options}
            onChanged={() => void load()}
            onNotice={setNotice}
          />
        ))}
      </ul>
    );
  }

  return (
    <div className="qm-page page-content">
      {/* 页名在宿主页头；写一条、页签、项目筛选、搜索收成一行，窗口窄了才折行。 */}
      <div className="qm-toolbar">
        <Composer
          host={host}
          options={options}
          onSaved={(next) => {
            setNotice(next);
            if (next.tone === 'neutral') void load();
          }}
        />
        <div className="qm-tabs" role="group" aria-label="按状态筛选">
          {STATUS_TABS.map((tab) => (
            <button
              key={tab}
              type="button"
              className="qm-tab"
              aria-pressed={tab === status}
              onClick={() => {
                setStatus(tab);
                setSelected(new Set());
              }}
            >
              {STATUS_LABELS[tab]}
              <span className="qm-count">{String(tabCount(tab, counts))}</span>
            </button>
          ))}
        </div>
        {/* 和项目标签同一种输入框：从候选里挑或直接打，清空就是全部项目；不用系统原生下拉。 */}
        <input
          className="field-input qm-filter-project"
          list="qm-filter-project-list"
          value={projectFilter}
          placeholder="全部项目"
          aria-label="按项目筛选"
          onChange={(event) => setProjectFilter(event.target.value)}
        />
        <datalist id="qm-filter-project-list">
          {filterOptions.map((name) => (
            <option key={name} value={name} />
          ))}
        </datalist>
        <input
          className="field-input qm-search"
          type="search"
          value={query}
          placeholder="搜正文、来源、项目"
          aria-label="搜索随手记"
          onChange={(event) => setQuery(event.target.value)}
        />
      </div>
      {choices.registryAvailable ? null : (
        <p className="qm-hint">没有接上项目工作台，项目标签照常手填，以前填过的会出现在候选里。</p>
      )}
      {notice === null ? null : (
        <NoticeBar
          className="qm-notice"
          tone={notice.tone}
          role={notice.tone === 'danger' ? 'alert' : 'status'}
          text={notice.text}
          onClose={() => setNotice(null)}
        />
      )}
      <div className="qm-scroll">
        {phase === 'ready' && entries.length > 0 ? (
          <label className="check qm-select-all">
            <input
              type="checkbox"
              checked={allChecked}
              onChange={() => setSelected((current) => toggledAll(current, entries))}
            />
            <span>{allChecked ? '取消全选' : `全选这 ${String(entries.length)} 条`}</span>
          </label>
        ) : null}
        {body}
      </div>
      {picked.length === 0 ? null : (
        <div className="qm-bulk" role="toolbar" aria-label="对选中的随手记">
          <span className="qm-bulk-count">{`已选 ${String(picked.length)} 条`}</span>
          {bulkActionsOf(status).map((action) => (
            <button
              key={action}
              type="button"
              className={
                action === 'purge'
                  ? 'btn btn-danger'
                  : action === 'summary'
                    ? 'btn btn-primary'
                    : 'btn'
              }
              disabled={bulkBusy}
              onClick={() => void bulk(action)}
            >
              {BULK_LABELS[action]}
            </button>
          ))}
          <button className="link-btn" type="button" onClick={() => setSelected(new Set())}>
            取消选择
          </button>
        </div>
      )}
      {dialog?.kind === 'summary' ? (
        <SummaryDialog host={host} ids={dialog.ids} onClose={closeDialog} />
      ) : null}
      {dialog?.kind === 'task' ? (
        <TaskDialog host={host} ids={dialog.ids} onClose={closeDialog} />
      ) : null}
      {dialog?.kind === 'purge' ? (
        <PurgeDialog
          count={dialog.ids.length}
          onCancel={() => setDialog(null)}
          onConfirm={() => void purge(dialog.ids)}
        />
      ) : null}
    </div>
  );
}
