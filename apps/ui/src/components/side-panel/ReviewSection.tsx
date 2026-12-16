/**
 * 右栏「审阅」（走查第 31 条）：这段对话绑了工作区才出现，切「上一轮 / 未提交 / 相对分支」看改了哪些文件，
 * 点一行在下面展开差异（统一视图：旧、新两栏行号，红绿底只在加上、删去的行上）；差异里选几行右键能添加到会话、加评论。
 * 「上一轮」接的是原来右栏「改动文件」那份撤回清单（只取最近一件活），差异用撤回中心同一份按行对比；
 * 这时「改动文件」组不再单独画，合成这一处（ChangesSection 看会话有没有工作区）。
 * 「未提交」「相对分支」经项目插件跑只读的 git，工作区不是 git 仓库时这两种不给。
 */
import { useEffect, useMemo, useState } from 'react';
import {
  WORKSPACE_DIFF_LIMIT_BYTES,
  WORKSPACE_FILES_OP,
  workspaceChangesOf,
  workspaceDiffOf,
  type WorkspaceChange,
  type WorkspaceChangesResult,
  type WorkspaceDiffResult,
  type WorktreeUndoItem,
} from '@feng/contracts';
import { lineDiff } from '@host';
import { useRuntime } from '../../host/react';
import { visibleChanges } from './ChangesSection';
import {
  lineDiffRows,
  rowsQuote,
  unifiedRows,
  type LineRow,
  type LineSelection,
} from './diff-rows';
import type { TreeRoot } from './file-tree';
import { LineView } from './LineView';
import {
  changeName,
  emptyChangesText,
  latestRound,
  moreChangesText,
  pickScope,
  REVIEW_SCOPE_TEXT,
  reviewScopes,
  type ReviewScope,
} from './review-state';
import {
  addPathToSession,
  addQuoteToSession,
  useComposer,
  useShownWorkspaces,
} from './side-workspace';
import { copyText, type MenuItem } from './SideMenu';
import { useUndoDetail, useUndoItems } from './undo-items';
import { requestWorkspaceFiles } from './workspace-files-api';
import { sizeText } from './preview-text';
import './side-files.css';

type Loaded<T> =
  | { readonly phase: 'loading' }
  | { readonly phase: 'ready'; readonly value: T }
  | { readonly phase: 'error'; readonly error: string };

function Status({ text, error, onRetry }: { text: string; error?: boolean; onRetry?: () => void }) {
  return (
    <div className="side-files-error" role={error === true ? 'alert' : 'status'}>
      <p className={error === true ? 'side-error' : 'side-empty'}>{text}</p>
      {onRetry !== undefined ? (
        <button type="button" className="side-more" onClick={onRetry}>
          重试
        </button>
      ) : null}
    </div>
  );
}

function Counts({ added, removed }: { added: number | null; removed: number | null }) {
  if (added === null && removed === null) return null;
  return (
    <span className="side-change-count" aria-hidden="true">
      <span className="side-change-add">+{added ?? 0}</span>
      <span className="side-change-del">−{removed ?? 0}</span>
    </span>
  );
}

/** 一段差异：给行、给菜单（选几行添加到会话、加评论、复制）。 */
function DiffBody({
  path,
  rows,
  idPrefix,
  onFile,
  onQuote,
}: {
  path: string;
  rows: readonly LineRow[];
  idPrefix: string;
  onFile: () => void;
  onQuote: (kind: 'add' | 'reply', quote: { from: string; text: string }) => void;
}) {
  const items = (selection: LineSelection | null): MenuItem[] => {
    const quote = rowsQuote(path, rows, selection, true);
    if (quote === null) return [{ id: 'add', label: '添加到会话', run: onFile }];
    return [
      { id: 'add', label: '添加到会话', run: () => onQuote('add', quote) },
      { id: 'comment', label: '加评论', run: () => onQuote('reply', quote) },
      { id: 'copy', label: '复制这几行', run: () => void copyText(quote.text) },
    ];
  };
  return (
    <LineView
      rows={rows}
      label={`${path} 的改动`}
      idPrefix={idPrefix}
      diff
      menuItems={items}
      menuLabel={`${path} 改动的操作`}
    />
  );
}

/** 上一轮一行展开后的差异：撤回记录改之前、改之后的全文按行对比。 */
function UndoDiff({
  item,
  onQuote,
  onFile,
  onOpenCenter,
}: {
  item: WorktreeUndoItem;
  onQuote: (kind: 'add' | 'reply', quote: { from: string; text: string }) => void;
  onFile: () => void;
  onOpenCenter: () => void;
}) {
  const detail = useUndoDetail(item.id);
  const rows = useMemo(
    () => (detail.phase === 'ready' ? lineDiffRows(lineDiff(detail.before, detail.after)) : []),
    [detail],
  );
  return (
    <div className="side-review-diff">
      {detail.phase === 'loading' ? <Status text="正在读…" /> : null}
      {detail.phase === 'error' ? (
        <Status text={detail.error} error onRetry={detail.retry} />
      ) : null}
      {detail.phase === 'ready' ? (
        <DiffBody
          path={item.relativePath}
          rows={rows}
          idPrefix={`side-undo-${item.id}`}
          onFile={onFile}
          onQuote={onQuote}
        />
      ) : null}
      <button type="button" className="side-more" onClick={onOpenCenter}>
        到撤回中心看（要撤回在那里）
      </button>
    </div>
  );
}

/** git 一行展开后的差异。 */
function GitDiff({
  sessionId,
  root,
  scope,
  base,
  change,
  onQuote,
  onFile,
}: {
  sessionId: string;
  root: number;
  scope: 'uncommitted' | 'branch';
  base: string;
  change: WorkspaceChange;
  onQuote: (kind: 'add' | 'reply', quote: { from: string; text: string }) => void;
  onFile: () => void;
}) {
  const [state, setState] = useState<Loaded<WorkspaceDiffResult>>({ phase: 'loading' });
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let live = true;
    setState({ phase: 'loading' });
    void requestWorkspaceFiles(
      WORKSPACE_FILES_OP.diff,
      { sessionId, root, scope, base, path: change.path },
      workspaceDiffOf,
    ).then((reply) => {
      if (live)
        setState(
          reply.ok
            ? { phase: 'ready', value: reply.value }
            : { phase: 'error', error: reply.error },
        );
    });
    return () => {
      live = false;
    };
  }, [sessionId, root, scope, base, change.path, attempt]);
  const rows = useMemo(
    () => (state.phase === 'ready' ? unifiedRows(state.value.diff) : []),
    [state],
  );
  if (state.phase === 'loading') return <Status text="正在读…" />;
  if (state.phase === 'error')
    return <Status text={state.error} error onRetry={() => setAttempt((value) => value + 1)} />;
  if (state.value.binary) return <Status text="二进制文件，不逐行比" />;
  return (
    <div className="side-review-diff">
      {state.value.truncated ? (
        <Status text={`改动太大，只显示前 ${sizeText(WORKSPACE_DIFF_LIMIT_BYTES)}`} />
      ) : null}
      {rows.length === 0 ? (
        <Status text="没有逐行的改动（只换了权限或是空文件）" />
      ) : (
        <DiffBody
          path={change.path}
          rows={rows}
          idPrefix={`side-git-${scope}-${encodeURIComponent(change.path).replace(/%/gu, '_')}`}
          onFile={onFile}
          onQuote={onQuote}
        />
      )}
    </div>
  );
}

/** 换了对话或工作区就整块换新（按 key 重挂）：范围、展开的那行、查过的 git 都从头来。 */
export function ReviewSection() {
  const { sessionId, roots, signature } = useShownWorkspaces();
  if (sessionId === '' || roots.length === 0) return null;
  return <ReviewBody key={`${sessionId}\n${signature}`} sessionId={sessionId} roots={roots} />;
}

function ReviewBody({ sessionId, roots }: { sessionId: string; roots: readonly TreeRoot[] }) {
  const runtime = useRuntime();
  const composer = useComposer();
  const items = useUndoItems();
  const [scope, setScope] = useState<ReviewScope>('last');
  const [rootIndex, setRootIndex] = useState(0);
  const [base, setBase] = useState('');
  const [attempt, setAttempt] = useState(0);
  const [changes, setChanges] = useState<Loaded<WorkspaceChangesResult>>({ phase: 'loading' });
  /** 每个工作区是不是 git 仓库：查过才知道，null 是还没查清。 */
  const [git, setGit] = useState<Readonly<Record<number, boolean>>>({});
  const [openKey, setOpenKey] = useState('');
  const [notice, setNotice] = useState('');

  const { latest, earlier } = latestRound(visibleChanges(items, sessionId));
  const scopes = reviewScopes(latest.length, git[rootIndex] ?? null);
  const active = pickScope(scope, scopes);
  const gitScope = active === 'uncommitted' || active === 'branch' ? active : null;

  useEffect(() => {
    if (gitScope === null) return;
    let live = true;
    setChanges({ phase: 'loading' });
    void requestWorkspaceFiles(
      WORKSPACE_FILES_OP.changes,
      { sessionId, root: rootIndex, scope: gitScope, base: gitScope === 'branch' ? base : '' },
      workspaceChangesOf,
    ).then((reply) => {
      if (!live) return;
      if (!reply.ok) {
        setChanges({ phase: 'error', error: reply.error });
        return;
      }
      setGit((current) => ({ ...current, [rootIndex]: reply.value.git }));
      setChanges({ phase: 'ready', value: reply.value });
    });
    return () => {
      live = false;
    };
  }, [gitScope, sessionId, rootIndex, base, attempt]);

  const root: TreeRoot = roots.find((item) => item.index === rootIndex) ?? roots[0]!;

  const onQuote = (kind: 'add' | 'reply', quote: { from: string; text: string }) =>
    setNotice(addQuoteToSession(composer, sessionId, kind, quote));
  const addFile = (path: string) =>
    setNotice(addPathToSession(composer, sessionId, root, path, false));
  const openCenter = (item?: WorktreeUndoItem) => {
    const opened = runtime.runCommand('undo-center.open');
    if (opened && item !== undefined) runtime.store.setState({ focus: `undo:${item.id}` });
    setNotice(opened ? '' : '没能打开撤回中心：撤回中心插件关着。到设置「插件」里打开它后再试');
  };
  const toggle = (key: string) => setOpenKey((current) => (current === key ? '' : key));

  let list;
  if (active === null) {
    // 工作区不是 git 仓库，这段对话也还没有成员改过文件：两句并一句。
    list = <Status text={`这个工作区不是 git 仓库；${emptyChangesText('last', '')}`} />;
  } else if (active === 'last') {
    list = (
      <ul className="side-list">
        {latest.map((item) => {
          const key = `last:${item.id}`;
          return (
            <li key={item.id}>
              <button
                type="button"
                className="side-change"
                aria-expanded={openKey === key}
                aria-label={`${item.label}${item.added === undefined && item.removed === undefined ? '' : `，加 ${String(item.added ?? 0)} 行，删 ${String(item.removed ?? 0)} 行`}`}
                onClick={() => toggle(key)}
              >
                <span className="side-change-label">{item.label}</span>
                <Counts added={item.added ?? null} removed={item.removed ?? null} />
              </button>
              {openKey === key ? (
                <UndoDiff
                  item={item}
                  onQuote={onQuote}
                  onFile={() => addFile(item.relativePath)}
                  onOpenCenter={() => openCenter(item)}
                />
              ) : null}
            </li>
          );
        })}
        {earlier > 0 ? (
          <li>
            <button type="button" className="side-more" onClick={() => openCenter()}>
              更早的 {earlier} 处改动，到撤回中心看
            </button>
          </li>
        ) : null}
      </ul>
    );
  } else if (changes.phase === 'loading') {
    list = <Status text="正在读…" />;
  } else if (changes.phase === 'error') {
    list = <Status text={changes.error} error onRetry={() => setAttempt((value) => value + 1)} />;
  } else if (!changes.value.git) {
    list = <Status text="这个工作区不是 git 仓库" />;
  } else {
    const result = changes.value;
    list = (
      <>
        {active === 'branch' ? (
          <select
            className="side-review-select"
            aria-label="相对哪个分支"
            value={result.base}
            onChange={(event) => {
              setBase(event.target.value);
              setOpenKey('');
            }}
          >
            {result.base === '' ? <option value="">没有别的分支</option> : null}
            {result.branches
              .filter((name) => name !== result.branch)
              .map((name) => (
                <option key={name} value={name}>
                  {name}
                </option>
              ))}
          </select>
        ) : null}
        {result.changes.length === 0 ? (
          <Status text={emptyChangesText(active, result.base)} />
        ) : (
          <ul className="side-list">
            {result.changes.map((change) => {
              const key = `${active}:${change.path}`;
              return (
                <li key={key}>
                  <button
                    type="button"
                    className="side-change"
                    aria-expanded={openKey === key}
                    aria-label={changeName(change)}
                    onClick={() => toggle(key)}
                  >
                    <span className="side-change-label">{change.path}</span>
                    <Counts added={change.added} removed={change.removed} />
                  </button>
                  {openKey === key ? (
                    <GitDiff
                      sessionId={sessionId}
                      root={root.index}
                      scope={active}
                      base={result.base}
                      change={change}
                      onQuote={onQuote}
                      onFile={() => addFile(change.path)}
                    />
                  ) : null}
                </li>
              );
            })}
            {result.more > 0 ? (
              <li>
                <p className="side-empty">{moreChangesText(result.more)}</p>
              </li>
            ) : null}
          </ul>
        )}
      </>
    );
  }

  return (
    <section className="side-group" aria-label="审阅改动" data-kind="side-review">
      <h3 className="side-head">
        <span>审阅</span>
      </h3>
      {roots.length > 1 ? (
        <select
          className="side-review-select"
          aria-label="看哪个工作区"
          value={root.index}
          onChange={(event) => {
            setRootIndex(Number(event.target.value));
            setBase('');
            setOpenKey('');
          }}
        >
          {roots.map((item) => (
            <option key={item.index} value={item.index}>
              {item.name}
            </option>
          ))}
        </select>
      ) : null}
      {scopes.length > 1 ? (
        <div className="side-review-scopes" role="group" aria-label="看哪些改动">
          {scopes.map((item) => (
            <button
              key={item}
              type="button"
              className="side-review-scope"
              aria-pressed={item === active}
              onClick={() => {
                setScope(item);
                setOpenKey('');
              }}
            >
              {REVIEW_SCOPE_TEXT[item]}
            </button>
          ))}
        </div>
      ) : null}
      {list}
      {notice !== '' ? (
        <p className="side-error" role="status">
          {notice}
        </p>
      ) : null}
    </section>
  );
}
