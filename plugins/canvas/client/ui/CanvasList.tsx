/**
 * 左栏的画布清单：按名字排，点哪张亮哪张；每行右键（或 Shift+F10、行尾「更多」）出「改名」「删除」。
 * 改名就地改；删除先问一句，整个画布文件夹进系统回收站，能从回收站还原。
 */
import { Dialog, Icon, Popover, type PluginHost } from '@host';
import { useRef, useState, type KeyboardEvent } from 'react';
import { ask, type CanvasSummary } from './api';
import { cancelsOnKey } from './name-keys';
import { IMPORT_SWITCH_NOTE, switchBlocked } from './switch-lock';

/** 菜单里上下键挪焦点：和左栏其他右键菜单一样。 */
function moveFocus(event: KeyboardEvent<HTMLDivElement>): void {
  if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
  event.preventDefault();
  const items = [...event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')];
  const at = items.indexOf(document.activeElement as HTMLButtonElement);
  const next = event.key === 'ArrowDown' ? at + 1 : at - 1;
  items[(next + items.length) % items.length]?.focus();
}

export function CanvasList({
  host,
  canvases,
  current,
  importing,
  onPick,
  onRenamed,
  onDeleted,
  beforeChange,
}: {
  readonly host: PluginHost;
  readonly canvases: readonly CanvasSummary[];
  readonly current: string;
  readonly importing: boolean;
  readonly onPick: (name: string) => void;
  readonly onRenamed: (from: string, to: string) => void;
  readonly onDeleted: (name: string) => void;
  /** 改名、删除之前：正在看的那张先把没存的存掉，免得存到旧名字下。 */
  readonly beforeChange: (name: string) => Promise<void>;
}) {
  const [menuFor, setMenuFor] = useState('');
  const [renaming, setRenaming] = useState('');
  const [deleting, setDeleting] = useState('');
  const rows = useRef(new Map<string, HTMLButtonElement>());

  return (
    <>
      <ul className="cv-list-items">
        {canvases.map((item) => {
          const blocked = switchBlocked(item.name, current, importing);
          if (renaming === item.name) {
            return (
              <li key={item.name}>
                <RenameField
                  host={host}
                  name={item.name}
                  beforeChange={beforeChange}
                  onDone={(to) => {
                    setRenaming('');
                    if (to !== item.name) onRenamed(item.name, to);
                  }}
                  onCancel={() => {
                    setRenaming('');
                    rows.current.get(item.name)?.focus();
                  }}
                />
              </li>
            );
          }
          return (
            <li
              key={item.name}
              className="cv-list-row"
              onContextMenu={(event) => {
                event.preventDefault();
                if (!importing) setMenuFor(item.name);
              }}
            >
              <Popover.Root
                open={menuFor === item.name}
                onOpenChange={(open) => {
                  if (!open) setMenuFor('');
                }}
              >
                <Popover.Anchor asChild>
                  <button
                    type="button"
                    ref={(element) => {
                      if (element === null) rows.current.delete(item.name);
                      else rows.current.set(item.name, element);
                    }}
                    className="cv-list-item"
                    aria-current={item.name === current ? 'page' : undefined}
                    disabled={blocked}
                    title={blocked ? IMPORT_SWITCH_NOTE : undefined}
                    onClick={() => onPick(item.name)}
                    onKeyDown={(event) => {
                      if ((event.shiftKey && event.key === 'F10') || event.key === 'ContextMenu') {
                        event.preventDefault();
                        if (!importing) setMenuFor(item.name);
                      }
                      if (event.key === 'F2' && !importing) {
                        event.preventDefault();
                        setRenaming(item.name);
                      }
                    }}
                  >
                    {item.name}
                  </button>
                </Popover.Anchor>
                <button
                  type="button"
                  className="cv-list-more"
                  aria-label={`「${item.name}」的更多操作`}
                  aria-haspopup="menu"
                  disabled={importing}
                  onClick={() => setMenuFor(item.name)}
                >
                  <Icon name="dots" />
                </button>
                <Popover.Portal>
                  <Popover.Content
                    className="popover path-menu"
                    role="menu"
                    aria-label={`「${item.name}」`}
                    side="right"
                    align="start"
                    sideOffset={4}
                    collisionPadding={16}
                    onKeyDown={moveFocus}
                    onCloseAutoFocus={(event) => {
                      event.preventDefault();
                      rows.current.get(item.name)?.focus();
                    }}
                  >
                    <button
                      type="button"
                      role="menuitem"
                      className="path-menu-item"
                      onClick={() => {
                        setMenuFor('');
                        setRenaming(item.name);
                      }}
                    >
                      改名
                    </button>
                    <button
                      type="button"
                      role="menuitem"
                      className="path-menu-item"
                      onClick={() => {
                        setMenuFor('');
                        setDeleting(item.name);
                      }}
                    >
                      删除…
                    </button>
                  </Popover.Content>
                </Popover.Portal>
              </Popover.Root>
            </li>
          );
        })}
      </ul>
      {deleting === '' ? null : (
        <DeleteDialog
          host={host}
          name={deleting}
          beforeChange={beforeChange}
          onClose={(deleted) => {
            const name = deleting;
            setDeleting('');
            if (deleted) onDeleted(name);
            else rows.current.get(name)?.focus();
          }}
        />
      )}
    </>
  );
}

function RenameField({
  host,
  name,
  beforeChange,
  onDone,
  onCancel,
}: {
  readonly host: PluginHost;
  readonly name: string;
  readonly beforeChange: (name: string) => Promise<void>;
  readonly onDone: (to: string) => void;
  readonly onCancel: () => void;
}) {
  const [value, setValue] = useState(name);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const submit = async (): Promise<void> => {
    const to = value.trim();
    if (busy) return;
    if (to === '' || to === name) {
      onCancel();
      return;
    }
    setBusy(true);
    await beforeChange(name);
    const reply = await ask(host, 'canvas.rename', { name, to });
    setBusy(false);
    if (reply.ok) onDone(to);
    else setError(reply.error);
  };

  return (
    <form
      className="cv-new-form"
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
    >
      <input
        className="cv-input"
        value={value}
        aria-label={`「${name}」的新名字`}
        aria-invalid={error === '' ? undefined : true}
        autoFocus
        disabled={busy}
        onFocus={(event) => event.currentTarget.select()}
        onChange={(event) => {
          setValue(event.target.value);
          setError('');
        }}
        onKeyDown={(event) => {
          if (cancelsOnKey(event.key, event.nativeEvent.isComposing)) onCancel();
        }}
      />
      {error === '' ? null : (
        <p className="cv-error" role="alert">
          {error}
        </p>
      )}
      <div className="cv-new-actions">
        <button type="submit" className="btn btn-primary" disabled={busy || value.trim() === ''}>
          {busy ? '正在改名…' : '改名'}
        </button>
        <button type="button" className="btn" disabled={busy} onClick={onCancel}>
          取消
        </button>
      </div>
    </form>
  );
}

function DeleteDialog({
  host,
  name,
  beforeChange,
  onClose,
}: {
  readonly host: PluginHost;
  readonly name: string;
  readonly beforeChange: (name: string) => Promise<void>;
  readonly onClose: (deleted: boolean) => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const remove = async (): Promise<void> => {
    setBusy(true);
    setError('');
    await beforeChange(name);
    const reply = await ask(host, 'canvas.delete', { name });
    setBusy(false);
    if (reply.ok) onClose(true);
    else setError(reply.error);
  };

  return (
    <Dialog.Root open onOpenChange={(open) => (open || busy ? undefined : onClose(false))}>
      <Dialog.Portal>
        <Dialog.Overlay className="dialog-overlay" />
        <Dialog.Content className="dialog" role="alertdialog" aria-describedby="cv-delete-what">
          <Dialog.Title className="dialog-title">删除画布「{name}」？</Dialog.Title>
          <p id="cv-delete-what">画布和它的素材一起进系统回收站，要找回从回收站还原。</p>
          {error === '' ? null : (
            <p className="field-error" role="alert">
              {error}
            </p>
          )}
          <div className="dialog-actions">
            <button
              type="button"
              className="btn"
              autoFocus
              disabled={busy}
              onClick={() => onClose(false)}
            >
              取消
            </button>
            <button
              type="button"
              className="btn btn-danger"
              disabled={busy}
              onClick={() => void remove()}
            >
              {busy ? '正在删除…' : '删除'}
            </button>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
