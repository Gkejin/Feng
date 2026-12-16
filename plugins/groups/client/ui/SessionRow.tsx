/**
 * 左栏一行会话（走查 30、72）：执行者头像、标题、在回话、等你批准、需要您的输入；悬停出和界面一致的提示（不用系统 title）。
 * 右键、Shift+F10、菜单键都开这一行的菜单：鼠标右键出在鼠标处，键盘开的贴着行尾「⋯」。F2 改名。
 * 勾选模式下整行换成勾选框，点了只勾不打开。
 */
import { useState, type KeyboardEvent, type ReactNode } from 'react';
import { AWAITING_INPUT_LABEL, Icon, MemberAvatar, Popover, type SessionView } from '@host';
import { useHoverTip } from './HoverTip';
import { renameKeyAction } from './rename-keys';

type IconName = Parameters<typeof Icon>[0]['name'];

/** 菜单里的一项。 */
export interface RowAction {
  readonly id: string;
  readonly label: string;
  readonly icon: IconName;
  readonly danger?: boolean;
  readonly run: () => void;
}

export interface RowMember {
  readonly id: string;
  readonly label: string;
  readonly color: string;
}

export interface RowPick {
  readonly checked: boolean;
  readonly disabled: boolean;
  readonly onToggle: () => void;
}

export interface SessionRowProps {
  readonly session: SessionView;
  /** 标题怎么画：搜索时带高亮，平时就是标题。 */
  readonly label?: ReactNode;
  readonly executor: RowMember | null;
  readonly current: boolean;
  /** live 在回话，hot 有卡等你批准，ask 有问答卡等你回答；空串什么都不标。 */
  readonly status: '' | 'live' | 'hot' | 'ask';
  /** 挂在别的会话下面（侧边会话）：往里缩一格。 */
  readonly nested?: boolean;
  readonly tipLines: readonly string[];
  readonly actions: readonly RowAction[];
  readonly onOpen: () => void;
  /** 给了就能改名（菜单第一项和 F2）。 */
  readonly onRename?: (title: string) => void;
  /** 勾选模式：给了就画勾选框。 */
  readonly pick?: RowPick;
}

const STATUS_TEXT = { live: '在回话', hot: '等你批准', ask: AWAITING_INPUT_LABEL } as const;

export function SessionRow({
  session,
  label,
  executor,
  current,
  status,
  nested = false,
  tipLines,
  actions,
  onOpen,
  onRename,
  pick,
}: SessionRowProps) {
  const [menuOpen, setMenuOpen] = useState(false);
  /** 右键打开时菜单出在鼠标处；键盘或「⋯」打开时为 null，菜单贴着「⋯」。 */
  const [menuAt, setMenuAt] = useState<{ x: number; y: number } | null>(null);
  const [renaming, setRenaming] = useState<string | null>(null);
  const { props: tipProps, tip } = useHoverTip(tipLines);
  const title = session.title;
  const rowClass = 'session-row' + (nested ? ' is-nested' : '');
  const avatar =
    executor === null ? (
      <span className="session-avatar is-empty" aria-hidden="true" />
    ) : (
      <MemberAvatar
        memberId={executor.id}
        label={executor.label}
        color={executor.color}
        className="seal session-avatar"
      />
    );

  if (pick !== undefined) {
    return (
      <li data-session-id={session.id}>
        <div className={rowClass}>
          <label className="session-item session-pick" {...tipProps}>
            <input
              type="checkbox"
              aria-label={`选中「${title}」`}
              checked={pick.checked}
              disabled={pick.disabled}
              onChange={pick.onToggle}
            />
            <span className="session-title">{label ?? title}</span>
            {status === '' ? null : (
              <span className={'session-status is-' + status}>{STATUS_TEXT[status]}</span>
            )}
          </label>
          {tip}
        </div>
      </li>
    );
  }

  const startRename = (): void => {
    setMenuOpen(false);
    setRenaming(title);
  };
  const commitRename = (): void => {
    const next = (renaming ?? '').trim();
    setRenaming(null);
    if (next !== '' && next !== title) onRename?.(next);
  };
  const menu: readonly RowAction[] =
    onRename === undefined
      ? actions
      : [{ id: 'rename', label: '改名', icon: 'pencil', run: startRename }, ...actions];

  const onRowKey = (event: KeyboardEvent<HTMLButtonElement>): void => {
    tipProps.onKeyDown?.(event);
    if (event.key === 'F2' && onRename !== undefined) {
      event.preventDefault();
      startRename();
    } else if ((event.key === 'F10' && event.shiftKey) || event.key === 'ContextMenu') {
      event.preventDefault();
      setMenuAt(null);
      setMenuOpen(true);
    }
  };

  return (
    <li data-session-id={session.id}>
      <div className={rowClass}>
        {renaming !== null ? (
          <input
            className="session-rename"
            aria-label={`给「${title}」起新名字`}
            maxLength={40}
            autoFocus
            value={renaming}
            onFocus={(event) => event.currentTarget.select()}
            onChange={(event) => setRenaming(event.target.value)}
            onBlur={commitRename}
            onKeyDown={(event) => {
              const action = renameKeyAction(event.key, event.nativeEvent.isComposing);
              if (action === 'commit') {
                event.preventDefault();
                commitRename();
              } else if (action === 'cancel') {
                event.preventDefault();
                setRenaming(null);
              }
            }}
          />
        ) : (
          <button
            type="button"
            className="session-item"
            aria-current={current ? 'true' : undefined}
            aria-keyshortcuts={onRename === undefined ? 'Shift+F10' : 'Shift+F10 F2'}
            {...tipProps}
            onClick={onOpen}
            onContextMenu={(event) => {
              event.preventDefault();
              setMenuAt({ x: event.clientX, y: event.clientY });
              setMenuOpen(true);
            }}
            onKeyDown={onRowKey}
          >
            {avatar}
            <span className="session-title">{label ?? title}</span>
            {status === '' ? null : (
              <span className={'session-status is-' + status}>{STATUS_TEXT[status]}</span>
            )}
          </button>
        )}
        {renaming === null && tip}
        {renaming === null && menu.length > 0 && (
          <Popover.Root
            open={menuOpen}
            onOpenChange={(open) => {
              if (open) setMenuAt(null);
              setMenuOpen(open);
            }}
          >
            {menuAt !== null && menuOpen && (
              <Popover.Anchor
                className="session-menu-anchor"
                style={{ left: menuAt.x, top: menuAt.y }}
              />
            )}
            <Popover.Trigger asChild>
              <button
                type="button"
                className="icon-btn session-menu-btn"
                aria-label={`「${title}」的更多操作`}
              >
                <Icon name="dots" small />
              </button>
            </Popover.Trigger>
            <Popover.Portal>
              <Popover.Content className="popover" side="right" align="start" sideOffset={4}>
                <ul className="menu-list" aria-label={`「${title}」的操作`}>
                  {menu.map((action) => (
                    <li key={action.id}>
                      <button
                        type="button"
                        className={action.danger === true ? 'menu-danger' : undefined}
                        onClick={() => {
                          setMenuOpen(false);
                          action.run();
                        }}
                      >
                        <Icon name={action.icon} small />
                        {action.label}
                      </button>
                    </li>
                  ))}
                </ul>
              </Popover.Content>
            </Popover.Portal>
          </Popover.Root>
        )}
      </div>
    </li>
  );
}
