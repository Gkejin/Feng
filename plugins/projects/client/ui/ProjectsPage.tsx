/**
 * 项目工作台整页：顶部按「全部 / 开源 / 私人」筛选和搜索，下面一张张项目卡。
 * 四种状态都有交代：正在读清单、读失败（带重试）、还没登记任何项目、筛完没有匹配；长名字和长路径不撑破卡片。
 */
import { dayLabel, Icon, PageActions, useHost, type PluginHost } from '@host';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ask, isChangeEvent, STATE_EVENT } from './api';
import {
  EditDialog,
  GateDialog,
  RegisterDialog,
  RemoveDialog,
  type EditInput,
  type RegisterInput,
} from './Dialogs';
import {
  countsOf,
  filterProjects,
  FILTERS,
  folderInfoOf,
  gateLine,
  gateResultOf,
  projectsOf,
  statusText,
  visibilityLabel,
  type Filter,
  type FolderInfo,
  type GateResult,
  type ProjectView,
} from './model';

type Load =
  | { readonly kind: 'loading' }
  | { readonly kind: 'error'; readonly error: string }
  | { readonly kind: 'ready' };

type DialogState =
  | null
  | { readonly kind: 'register'; readonly folder: FolderInfo }
  | { readonly kind: 'edit'; readonly project: ProjectView }
  | { readonly kind: 'remove'; readonly project: ProjectView }
  | {
      readonly kind: 'gate';
      readonly project: ProjectView;
      readonly result: GateResult | null;
      readonly error: string;
    };

interface Notice {
  readonly tone: 'ok' | 'warn';
  readonly text: string;
}

export function ProjectsPage() {
  const host = useHost();
  return <ProjectsWorkbench host={host} />;
}

function ProjectsWorkbench({ host }: { readonly host: PluginHost }) {
  const [load, setLoad] = useState<Load>({ kind: 'loading' });
  const [projects, setProjects] = useState<ProjectView[]>([]);
  const [filter, setFilter] = useState<Filter>('all');
  const [query, setQuery] = useState('');
  const [notice, setNotice] = useState<Notice | null>(null);
  const [dialog, setDialog] = useState<DialogState>(null);
  const [busy, setBusy] = useState(false);
  const [dialogError, setDialogError] = useState('');
  const [pendingId, setPendingId] = useState<string | null>(null);
  const alive = useRef(true);

  // 已经读出过清单时，后来的刷新失败只给一条提示，不把整页换成错误。
  const loaded = useRef(false);

  const refresh = useCallback(async () => {
    const reply = await ask(host, 'projects.list');
    if (!alive.current) return;
    if (!reply.ok) {
      if (loaded.current) setNotice({ tone: 'warn', text: `清单没刷新：${reply.error}` });
      else setLoad({ kind: 'error', error: reply.error });
      return;
    }
    loaded.current = true;
    setProjects(projectsOf(reply.fields['projects']));
    setLoad({ kind: 'ready' });
  }, [host]);

  useEffect(() => {
    alive.current = true;
    void refresh();
    const stopChange = host.events.on(STATE_EVENT, (event) => {
      if (isChangeEvent(event)) void refresh();
    });
    const stopConnection = host.connection.on((connected) => {
      if (connected) void refresh();
    });
    return () => {
      alive.current = false;
      stopChange();
      stopConnection();
    };
  }, [host, refresh]);

  const shown = useMemo(() => filterProjects(projects, filter, query), [projects, filter, query]);
  const counts = useMemo(() => countsOf(projects), [projects]);
  const now = Date.now();

  const closeDialog = (): void => {
    setDialog(null);
    setDialogError('');
  };

  const startRegister = async (): Promise<void> => {
    setNotice(null);
    setPendingId('register');
    const reply = await ask(host, 'projects.inspect', { pick: true });
    setPendingId(null);
    if (!reply.ok) {
      setNotice({ tone: 'warn', text: reply.error });
      return;
    }
    if (reply.fields['canceled'] === true) return;
    const folder = folderInfoOf(reply.fields['folder']);
    if (folder === null) {
      setNotice({ tone: 'warn', text: '没读到这个文件夹的情况，再选一次' });
      return;
    }
    if (folder.registeredId !== null) {
      setNotice({ tone: 'warn', text: '这个文件夹已经登记过了' });
      return;
    }
    if (folder.status !== 'ok') {
      setNotice({ tone: 'warn', text: statusText(folder.status) });
      return;
    }
    setDialogError('');
    setDialog({ kind: 'register', folder });
  };

  const submitRegister = async (input: RegisterInput): Promise<void> => {
    setBusy(true);
    const reply = await ask(host, 'projects.add', { ...input });
    setBusy(false);
    if (!reply.ok) {
      setDialogError(reply.error);
      return;
    }
    closeDialog();
    setNotice({ tone: 'ok', text: `已登记「${input.name.trim()}」` });
    void refresh();
  };

  const submitEdit = async (project: ProjectView, input: EditInput): Promise<void> => {
    setBusy(true);
    const reply = await ask(host, 'projects.update', { id: project.id, patch: { ...input } });
    setBusy(false);
    if (!reply.ok) {
      setDialogError(reply.error);
      return;
    }
    closeDialog();
    setNotice({ tone: 'ok', text: '已保存' });
    void refresh();
  };

  const confirmRemove = async (project: ProjectView): Promise<void> => {
    setBusy(true);
    const reply = await ask(host, 'projects.remove', { id: project.id });
    setBusy(false);
    if (!reply.ok) {
      setDialogError(reply.error);
      return;
    }
    closeDialog();
    setNotice({ tone: 'ok', text: `已把「${project.name}」移出清单，电脑上的文件夹没动` });
    void refresh();
  };

  const runGate = async (project: ProjectView): Promise<void> => {
    setDialog({ kind: 'gate', project, result: null, error: '' });
    const reply = await ask(host, 'projects.gate', { id: project.id });
    if (!alive.current) return;
    const result = reply.ok ? gateResultOf(reply.fields) : null;
    setDialog((current) =>
      current?.kind === 'gate' && current.project.id === project.id
        ? {
            ...current,
            result,
            error: reply.ok ? (result === null ? '体检结果读不出来，再查一次' : '') : reply.error,
          }
        : current,
    );
  };

  const relocate = async (project: ProjectView): Promise<void> => {
    setNotice(null);
    setPendingId(project.id);
    const reply = await ask(host, 'projects.relocate', { id: project.id, pick: true });
    setPendingId(null);
    if (!reply.ok) {
      setNotice({ tone: 'warn', text: reply.error });
      return;
    }
    if (reply.fields['canceled'] === true) return;
    setNotice({ tone: 'ok', text: `已重新定位「${project.name}」` });
    void refresh();
  };

  const reveal = async (project: ProjectView): Promise<void> => {
    const reply = await ask(host, 'projects.reveal', { id: project.id });
    if (!reply.ok) setNotice({ tone: 'warn', text: reply.error });
  };

  const openMemory = (project: ProjectView): void => {
    if (!host.commands.run('memory.open')) {
      setNotice({ tone: 'warn', text: '记忆管理插件没开，打开后再看资料' });
      return;
    }
    if (project.memoryProject !== null) {
      setNotice({ tone: 'ok', text: `资料在记忆仓库「我的/项目/${project.memoryProject}」里` });
    }
  };

  return (
    <div className="pj-page">
      {/* 页名由统一页头写一次；「登记项目」放进页头右侧（走查第 48 条）。 */}
      <PageActions>
        <button
          type="button"
          className="btn btn-primary pj-add"
          disabled={pendingId === 'register'}
          onClick={() => void startRegister()}
        >
          <Icon name="plus" small />
          {pendingId === 'register' ? '正在选文件夹…' : '登记项目'}
        </button>
      </PageActions>
      <div className="page-content pj-inner">
        <p className="pj-subtitle">
          登记电脑上的开源项目和私人项目，源码留在原处，风只记位置和规矩。
        </p>

        <div className="pj-toolbar">
          <div className="pj-filters" role="group" aria-label="按分类筛选">
            {FILTERS.map((item) => (
              <button
                key={item.id}
                type="button"
                className="pj-filter"
                aria-pressed={filter === item.id}
                onClick={() => setFilter(item.id)}
              >
                {item.label} {counts[item.id]}
              </button>
            ))}
          </div>
          <label className="pj-search">
            <Icon name="search" small />
            <input
              className="pj-search-input"
              type="search"
              value={query}
              placeholder="搜项目名、说明或路径"
              aria-label="搜索项目"
              onChange={(event) => setQuery(event.target.value)}
            />
          </label>
        </div>

        {notice === null ? null : (
          <p
            className={notice.tone === 'ok' ? 'pj-notice is-ok' : 'pj-notice is-warn'}
            role="status"
          >
            {notice.text}
            <button
              type="button"
              className="pj-notice-close"
              aria-label="关掉这条提示"
              onClick={() => setNotice(null)}
            >
              <Icon name="x" small />
            </button>
          </p>
        )}

        <div className="pj-body">
          {load.kind === 'loading' ? (
            <p className="pj-state is-loading" aria-busy="true" role="status">
              正在读项目清单…
            </p>
          ) : load.kind === 'error' ? (
            <div className="pj-state is-error" role="alert">
              <p>项目清单没读出来：{load.error}</p>
              <button
                type="button"
                className="btn"
                onClick={() => {
                  setLoad({ kind: 'loading' });
                  void refresh();
                }}
              >
                重试
              </button>
            </div>
          ) : projects.length === 0 ? (
            <div className="pj-state is-empty">
              <p className="pj-empty-title">还没登记项目</p>
              <p>
                点「登记项目」选一个电脑上已有的项目文件夹，再点选开源或私人就好；文件夹不会被搬动。
              </p>
            </div>
          ) : shown.length === 0 ? (
            <div className="pj-state is-empty">
              <p>没有符合条件的项目。</p>
              <button
                type="button"
                className="btn"
                onClick={() => {
                  setFilter('all');
                  setQuery('');
                }}
              >
                清空筛选
              </button>
            </div>
          ) : (
            <ul className="pj-list">
              {shown.map((project) => (
                <ProjectCard
                  key={project.id}
                  project={project}
                  now={now}
                  pending={pendingId === project.id}
                  onReveal={() => void reveal(project)}
                  onGate={() => void runGate(project)}
                  onMemory={() => openMemory(project)}
                  onEdit={() => {
                    setDialogError('');
                    setDialog({ kind: 'edit', project });
                  }}
                  onRelocate={() => void relocate(project)}
                  onRemove={() => {
                    setDialogError('');
                    setDialog({ kind: 'remove', project });
                  }}
                />
              ))}
            </ul>
          )}
        </div>
      </div>

      {dialog?.kind === 'register' ? (
        <RegisterDialog
          folder={dialog.folder}
          busy={busy}
          error={dialogError}
          onSubmit={(input) => void submitRegister(input)}
          onClose={closeDialog}
        />
      ) : null}
      {dialog?.kind === 'edit' ? (
        <EditDialog
          project={dialog.project}
          busy={busy}
          error={dialogError}
          onSubmit={(input) => void submitEdit(dialog.project, input)}
          onClose={closeDialog}
        />
      ) : null}
      {dialog?.kind === 'remove' ? (
        <RemoveDialog
          project={dialog.project}
          busy={busy}
          error={dialogError}
          onConfirm={() => void confirmRemove(dialog.project)}
          onClose={closeDialog}
        />
      ) : null}
      {dialog?.kind === 'gate' ? (
        <GateDialog
          project={dialog.project}
          result={dialog.result}
          error={dialog.error}
          onRetry={() => void runGate(dialog.project)}
          onClose={closeDialog}
        />
      ) : null}
    </div>
  );
}

function ProjectCard({
  project,
  now,
  pending,
  onReveal,
  onGate,
  onMemory,
  onEdit,
  onRelocate,
  onRemove,
}: {
  readonly project: ProjectView;
  readonly now: number;
  readonly pending: boolean;
  readonly onReveal: () => void;
  readonly onGate: () => void;
  readonly onMemory: () => void;
  readonly onEdit: () => void;
  readonly onRelocate: () => void;
  readonly onRemove: () => void;
}) {
  const problem = statusText(project.status);
  const usable = problem === '';
  const openSource = project.visibility === 'open-source';
  return (
    <li className={usable ? 'pj-card' : 'pj-card is-broken'}>
      <div className="pj-card-head">
        <h2 className="pj-card-name" title={project.name}>
          {project.name}
        </h2>
        <span className={openSource ? 'pj-tag is-open' : 'pj-tag is-private'}>
          {visibilityLabel(project.visibility)}
        </span>
        {project.readonlyGuard ? <span className="pj-tag is-guard">只读保护</span> : null}
      </div>
      <p className="pj-path" title={project.rootPath}>
        {project.rootPath}
      </p>
      {usable ? null : (
        <p className="pj-card-problem" role="status">
          <Icon name="alert" small />
          {problem}
        </p>
      )}
      {project.note === null ? null : <p className="pj-card-note">{project.note}</p>}
      {openSource ? (
        <p className="pj-card-meta">
          {gateLine(
            project.lastGate,
            project.lastGate === null ? '' : dayLabel(project.lastGate.at, now),
          )}
        </p>
      ) : null}
      <div className="pj-card-actions">
        {usable ? (
          <button type="button" className="btn" onClick={onReveal}>
            打开文件夹
          </button>
        ) : (
          <button type="button" className="btn btn-primary" disabled={pending} onClick={onRelocate}>
            {pending ? '正在选文件夹…' : '重新定位'}
          </button>
        )}
        {openSource ? (
          <button type="button" className="btn" disabled={!usable} onClick={onGate}>
            公开体检
          </button>
        ) : null}
        {project.memoryProject === null ? null : (
          <button type="button" className="btn" onClick={onMemory}>
            看资料
          </button>
        )}
        <button type="button" className="btn" onClick={onEdit}>
          编辑
        </button>
        {usable ? (
          <button type="button" className="btn" disabled={pending} onClick={onRelocate}>
            {pending ? '正在选文件夹…' : '重新定位'}
          </button>
        ) : null}
        <button type="button" className="btn" onClick={onRemove}>
          移出清单
        </button>
      </div>
    </li>
  );
}
