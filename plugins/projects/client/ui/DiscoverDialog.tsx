/**
 * 「在这台电脑上找项目」弹窗：打开就在常放代码的几处找版本库，列出来让人勾，
 * 每行按后端猜的分类预选、能改，再一次登记勾上的。也能另选一个文件夹从那里找。
 * 四种状态都有交代：正在找、出错（带重试）、一个没找到、找到的全登记过；长名字和长路径不撑破。
 */
import type { PluginHost } from '@host';
import { useCallback, useEffect, useRef, useState } from 'react';
import { ask } from './api';
import { DialogShell } from './Dialogs';
import {
  ALL_REGISTERED_TEXT,
  addFieldsOf,
  allChecked,
  batchNotice,
  checkedRepos,
  discoverReplyOf,
  discoverViewOf,
  initialChoices,
  markRegistered,
  NONE_TEXT,
  submitLabel,
  summaryText,
  TRUNCATED_TEXT,
  withAllChecked,
  type Choices,
  type DiscoveredRepo,
  type DiscoverState,
} from './discover-model';
import type { Visibility } from './model';

const UNREADABLE_TEXT = '找到的结果读不出来，再找一次';

export function DiscoverDialog({
  host,
  onAdded,
  onClose,
}: {
  readonly host: PluginHost;
  /** 登记成功后告诉整页：刷新清单、挂一条提示。 */
  readonly onAdded: (notice: string) => void;
  readonly onClose: () => void;
}) {
  const [state, setState] = useState<DiscoverState>({ kind: 'running' });
  const [choices, setChoices] = useState<Choices>({});
  const [rowErrors, setRowErrors] = useState<Readonly<Record<string, string>>>({});
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const alive = useRef(true);
  // 已经找出过一批时，另选文件夹点了取消就留着原来那批。
  const last = useRef<DiscoverState | null>(null);

  const run = useCallback(
    async (pick: boolean) => {
      setMessage('');
      setState({ kind: 'running' });
      const reply = await ask(host, 'projects.discover', pick ? { pick: true } : {});
      if (!alive.current) return;
      if (!reply.ok) {
        setState({ kind: 'error', error: reply.error });
        return;
      }
      const parsed = discoverReplyOf(reply.fields);
      if (parsed === null) {
        setState({ kind: 'error', error: UNREADABLE_TEXT });
        return;
      }
      if (parsed.kind === 'canceled') {
        setState(last.current ?? { kind: 'error', error: '没选文件夹，这次没找' });
        return;
      }
      const next: DiscoverState = { ...parsed, kind: 'done' };
      last.current = next;
      setChoices(initialChoices(parsed.repos));
      setRowErrors({});
      setState(next);
    },
    [host],
  );

  useEffect(() => {
    alive.current = true;
    void run(false);
    return () => {
      alive.current = false;
    };
  }, [run]);

  const view = discoverViewOf(state);
  const repos = state.kind === 'done' ? state.repos : [];
  const picked = checkedRepos(repos, choices);

  const setChoice = (path: string, patch: Partial<Choices[string]>): void => {
    setChoices((current) => {
      const base = current[path];
      if (base === undefined) return current;
      return { ...current, [path]: { ...base, ...patch } };
    });
  };

  const submit = async (): Promise<void> => {
    if (state.kind !== 'done' || picked.length === 0) return;
    setBusy(true);
    setMessage('');
    const added: string[] = [];
    const done = new Set<string>();
    const errors: Record<string, string> = {};
    // 一个一个登记：清单写入本来就排队，失败的那行留着原因，不连累别的。
    for (const repo of picked) {
      const choice = choices[repo.path];
      if (choice === undefined) continue;
      const reply = await ask(host, 'projects.add', addFieldsOf(repo, choice));
      if (!alive.current) return;
      if (reply.ok) {
        added.push(repo.name);
        done.add(repo.path);
      } else {
        errors[repo.path] = reply.error;
      }
    }
    setBusy(false);
    const failed = Object.keys(errors).length;
    if (added.length > 0) onAdded(batchNotice(added, 0));
    if (failed === 0) {
      onClose();
      return;
    }
    const nextRepos = markRegistered(state.repos, done);
    const next: DiscoverState = { ...state, repos: nextRepos };
    last.current = next;
    setState(next);
    setRowErrors(errors);
    setMessage(batchNotice(added, failed));
  };

  return (
    <DialogShell title="在这台电脑上找项目" busy={busy} wide onClose={onClose}>
      <div className="pj-discover" aria-busy={view === 'running'}>
        {view === 'running' ? (
          <p className="pj-state is-loading" role="status">
            正在常放代码的几处找版本库，文件夹多的话要等一会儿…
          </p>
        ) : view === 'error' && state.kind === 'error' ? (
          <div className="pj-state is-error" role="alert">
            <p>没找成：{state.error}</p>
            <button type="button" className="btn" onClick={() => void run(false)}>
              重试
            </button>
          </div>
        ) : state.kind === 'done' ? (
          <>
            <p className="pj-discover-summary" role="status">
              {summaryText(state)}
              {view === 'none' ? `。${NONE_TEXT}` : ''}
              {view === 'all-registered' ? `。${ALL_REGISTERED_TEXT}` : ''}
            </p>
            {state.truncated ? <p className="pj-discover-note">{TRUNCATED_TEXT}</p> : null}
            {repos.length === 0 ? null : (
              <>
                {view === 'list' ? (
                  <label className="check pj-discover-all">
                    <input
                      type="checkbox"
                      checked={allChecked(repos, choices)}
                      disabled={busy}
                      onChange={(event) =>
                        setChoices(withAllChecked(repos, choices, event.target.checked))
                      }
                    />
                    全选还没登记的
                  </label>
                ) : null}
                <ul className="pj-discover-list" aria-label="找到的项目">
                  {repos.map((repo) => (
                    <DiscoverRow
                      key={repo.path}
                      repo={repo}
                      choice={choices[repo.path]}
                      error={rowErrors[repo.path] ?? ''}
                      disabled={busy}
                      onCheck={(checked) => setChoice(repo.path, { checked })}
                      onVisibility={(visibility) => setChoice(repo.path, { visibility })}
                    />
                  ))}
                </ul>
              </>
            )}
          </>
        ) : null}
      </div>
      {message === '' ? null : (
        <p className="field-error" role="alert">
          {message}
        </p>
      )}
      <div className="dialog-actions">
        <button
          type="button"
          className="btn"
          disabled={busy || view === 'running'}
          onClick={() => void run(true)}
        >
          另选文件夹找
        </button>
        <button type="button" className="btn" disabled={busy} onClick={onClose}>
          {view === 'list' ? '取消' : '关闭'}
        </button>
        {view === 'list' ? (
          <button
            type="button"
            className="btn btn-primary"
            disabled={busy || picked.length === 0}
            onClick={() => void submit()}
          >
            {submitLabel(picked.length, busy)}
          </button>
        ) : null}
      </div>
    </DialogShell>
  );
}

function DiscoverRow({
  repo,
  choice,
  error,
  disabled,
  onCheck,
  onVisibility,
}: {
  readonly repo: DiscoveredRepo;
  readonly choice: Choices[string] | undefined;
  readonly error: string;
  readonly disabled: boolean;
  readonly onCheck: (checked: boolean) => void;
  readonly onVisibility: (visibility: Visibility) => void;
}) {
  const id = `pj-discover-${encodeURIComponent(repo.path)}`;
  const registered = repo.registered || choice === undefined;
  return (
    <li className={registered ? 'pj-discover-row is-registered' : 'pj-discover-row'}>
      <input
        id={id}
        type="checkbox"
        className="pj-discover-check"
        checked={registered ? false : choice.checked}
        disabled={registered || disabled}
        aria-describedby={`${id}-path`}
        onChange={(event) => onCheck(event.target.checked)}
      />
      <div className="pj-discover-main">
        <label htmlFor={id} className="pj-discover-name" title={repo.name}>
          {repo.name}
        </label>
        <p id={`${id}-path`} className="pj-path" title={repo.path}>
          {repo.path}
        </p>
        {registered ? null : (
          <p className="pj-discover-reason">
            {repo.reasonText === '' ? '分类是风猜的，可以改' : `风猜的：${repo.reasonText}`}
          </p>
        )}
        {error === '' ? null : (
          <p className="pj-discover-error" role="alert">
            没登记上：{error}
          </p>
        )}
      </div>
      {registered ? (
        <span className="pj-tag is-private">已登记</span>
      ) : (
        <select
          className="field-input pj-discover-kind"
          aria-label={`「${repo.name}」的分类`}
          value={choice.visibility}
          disabled={disabled}
          onChange={(event) =>
            onVisibility(event.target.value === 'open-source' ? 'open-source' : 'private')
          }
        >
          <option value="private">私人</option>
          <option value="open-source">开源</option>
        </select>
      )}
    </li>
  );
}
