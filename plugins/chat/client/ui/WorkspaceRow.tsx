/**
 * 输入框下方一行的工作区（走查 20）：会话绑的本机文件夹，成员只在里面读写。
 * 没绑时只有一个安静的「选工作区」，点了直接弹系统选文件夹；绑了写文件夹名字（悬停看全路径），
 * 点开能加、移除某个、清空（清空就是不绑），最多 MAX_SESSION_WORKSPACES 个。
 * 「本地或工作副本」「分支」后端还给不出这个会话的数据，这一行不画它们。
 */
import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { Icon, messageOf, pickFolder } from '@host';
import { ChoiceMenu } from './ChoiceMenu';
import {
  addWorkspace,
  folderName,
  MAX_SESSION_WORKSPACES,
  removeWorkspace,
  workspaceSummary,
} from './composer-scope';
import { useWorkspaceService } from './workspace';

export function WorkspaceRow({
  sessionId,
  workspaces,
  disabled,
}: {
  readonly sessionId: string;
  readonly workspaces: readonly string[];
  readonly disabled: boolean;
}) {
  const ws = useWorkspaceService();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [note, setNote] = useState('');
  const list = useRef<HTMLUListElement>(null);
  const full = workspaces.length >= MAX_SESSION_WORKSPACES;
  // 浮层里把最后一个也移除了：浮层跟着没了，焦点落到「选工作区」，不掉到页面最外层。
  // 清单变空时「选工作区」还在等保存回话（按钮是禁用的，focus 落不上），等它能按了再把焦点放过去。
  const quiet = useRef<HTMLButtonElement>(null);
  const lastCount = useRef(workspaces.length);
  const refocus = useRef(false);
  useEffect(() => {
    if (lastCount.current > 0 && workspaces.length === 0) refocus.current = true;
    lastCount.current = workspaces.length;
  }, [workspaces.length]);
  useEffect(() => {
    if (!refocus.current || busy || workspaces.length > 0) return;
    refocus.current = false;
    const lost = document.activeElement === null || document.activeElement === document.body;
    if (lost) quiet.current?.focus();
  }, [busy, workspaces.length]);

  async function save(next: readonly string[]): Promise<boolean> {
    setBusy(true);
    setError('');
    try {
      await ws.setWorkspaces(sessionId, next);
      return true;
    } catch (failure: unknown) {
      setError(`没改成：${messageOf(failure)}。再试一次`);
      return false;
    } finally {
      setBusy(false);
    }
  }

  async function add(): Promise<void> {
    if (busy) return;
    setNote('');
    setError('');
    let picked: string;
    try {
      picked = await pickFolder('选一个文件夹当工作区');
    } catch (failure: unknown) {
      setError(`没打开选文件夹的窗口：${messageOf(failure)}`);
      return;
    }
    const result = addWorkspace(workspaces, picked);
    if (result.kind === 'duplicate') setNote(`「${folderName(picked)}」已经在工作区里`);
    else if (result.kind === 'full') setNote(`最多 ${MAX_SESSION_WORKSPACES} 个文件夹`);
    else if (result.kind === 'added') await save(result.next);
  }

  // 没绑：只给一个安静的入口，选好就绑上；出错就地说一句。
  if (workspaces.length === 0) {
    return (
      <div className="workspace-row" data-kind="workspace-row">
        <button
          ref={quiet}
          type="button"
          className="composer-pick is-quiet"
          disabled={disabled || busy}
          aria-busy={busy ? true : undefined}
          onClick={() => void add()}
        >
          <Icon name="folder" small />
          <span className="composer-pick-text">选工作区</span>
        </button>
        {error !== '' && (
          <span className="choice-error" role="alert">
            {error}
          </span>
        )}
      </div>
    );
  }

  /** 清单里上下键在各行的「移除」之间走，和别的浮层一样能只用键盘。 */
  function onListKey(event: KeyboardEvent<HTMLUListElement>): void {
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
    const buttons = [...(list.current?.querySelectorAll('button') ?? [])];
    if (buttons.length === 0) return;
    event.preventDefault();
    const at = buttons.indexOf(document.activeElement as HTMLButtonElement);
    const step = event.key === 'ArrowDown' ? 1 : -1;
    buttons[(at + step + buttons.length) % buttons.length]?.focus();
  }

  const body = (
    <div className="workspace-panel">
      <ul
        ref={list}
        className="picker-list workspace-list"
        aria-label="工作区文件夹"
        onKeyDown={onListKey}
      >
        {workspaces.map((path) => (
          <li key={path} className="picker-row workspace-item" title={path}>
            <span className="picker-icon" aria-hidden="true">
              <Icon name="folder" small />
            </span>
            <span className="picker-name">{folderName(path)}</span>
            <button
              type="button"
              className="icon-btn workspace-remove"
              aria-label={`移除${folderName(path)}`}
              title="移除"
              disabled={busy}
              onClick={() => void save(removeWorkspace(workspaces, path))}
            >
              <Icon name="x" small />
            </button>
          </li>
        ))}
      </ul>
      {note !== '' && (
        <p className="choice-note" role="status">
          {note}
        </p>
      )}
      {error !== '' && (
        <p className="choice-error" role="alert">
          {error}
        </p>
      )}
      <div className="choice-extra">
        <button
          type="button"
          className="link-btn"
          disabled={busy || full}
          title={full ? `最多 ${MAX_SESSION_WORKSPACES} 个文件夹` : undefined}
          onClick={() => void add()}
        >
          加文件夹
        </button>
        <button
          type="button"
          className="link-btn"
          disabled={busy}
          onClick={() => {
            void save([]).then((done) => {
              if (done) setOpen(false);
            });
          }}
        >
          清空
        </button>
      </div>
    </div>
  );

  return (
    <div className="workspace-row" data-kind="workspace-row">
      <ChoiceMenu
        idPrefix="workspace"
        label="工作区"
        open={open}
        onOpenChange={(next) => {
          if (next) {
            setError('');
            setNote('');
          }
          setOpen(next);
        }}
        trigger={
          <button
            type="button"
            className="composer-pick"
            aria-label={`工作区：${workspaces.map(folderName).join('、')}`}
            title={workspaces.join('\n')}
            disabled={disabled}
          >
            <Icon name="folder" small />
            <span className="composer-pick-text">{workspaceSummary(workspaces)}</span>
            <Icon name="chevronDown" small />
          </button>
        }
        rows={[]}
        onPick={() => undefined}
        body={body}
      />
    </div>
  );
}
