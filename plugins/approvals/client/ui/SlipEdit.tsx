import { useState } from 'react';
import { messageOf, Popover, shortPath, type ApprovalCard } from '@host';
import { editThenResubmit } from './session';
import { EDIT_CHOICES, splitPaths, type EditChoice } from './fields';

interface PendingEdit {
  readonly option: EditChoice;
  readonly patch: Record<string, unknown>;
  readonly detail: string;
}

/**
 * 签条上「改一步再批准」那个弹层：改路径、改参数或缩小到指定文件，这次先不批，成员照改的重新申请。
 * 换了卡由外面换 key 整个重来，正在写的不会带到下一张。
 */
export function SlipEdit({
  card,
  busy,
  onBusy,
  onSent,
}: {
  readonly card: ApprovalCard;
  readonly busy: boolean;
  readonly onBusy: (busy: boolean) => void;
  readonly onSent: () => void;
}) {
  const [editOpen, setEditOpen] = useState(false);
  const [choice, setChoice] = useState<EditChoice | ''>('');
  const [pathValue, setPathValue] = useState(() => card.paths.join('、'));
  const [paramValue, setParamValue] = useState(card.command);
  const [files, setFiles] = useState<readonly string[]>(card.paths);
  const [editError, setEditError] = useState('');
  const [lastEdit, setLastEdit] = useState<PendingEdit | null>(null);

  function patchFor(): PendingEdit | null {
    if (choice === '') {
      return null;
    }
    if (choice === '改路径') {
      const paths = splitPaths(pathValue);
      return paths.length > 0
        ? {
            option: choice,
            patch: { option: choice, paths },
            detail: `把位置换成 ${paths.join('、')}`,
          }
        : null;
    }
    if (choice === '改参数') {
      const command = paramValue.trim();
      return command !== ''
        ? { option: choice, patch: { option: choice, command }, detail: `把命令换成 ${command}` }
        : null;
    }
    return files.length > 0
      ? {
          option: choice,
          patch: { option: choice, paths: [...files] },
          detail: `只动 ${files.join('、')}`,
        }
      : null;
  }

  async function submitEdit(edit: PendingEdit): Promise<void> {
    if (busy) {
      return;
    }
    onBusy(true);
    setEditError('');
    setLastEdit(edit);
    try {
      await editThenResubmit(card, edit.patch, `改一下再来：${edit.detail}`);
      setEditOpen(false);
      setChoice('');
      onSent();
    } catch (failure: unknown) {
      setEditError(`没能发出修改要求：${messageOf(failure)}`);
    } finally {
      onBusy(false);
    }
  }

  return (
    <Popover.Root
      open={editOpen}
      onOpenChange={(open) => {
        setEditOpen(open);
        if (!open) {
          setChoice('');
          setEditError('');
        }
      }}
    >
      <Popover.Trigger asChild>
        <button type="button" className="link-btn" disabled={busy}>
          改一步再批准
        </button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          className="popover slip-edit-popover"
          side="top"
          align="end"
          sideOffset={8}
          collisionPadding={8}
        >
          {choice === '' ? (
            <div className="slip-edit-options">
              {EDIT_CHOICES.map((item) => (
                <button
                  key={item.value}
                  type="button"
                  className="slip-edit-option"
                  onClick={() => setChoice(item.value)}
                >
                  {item.label}
                </button>
              ))}
            </div>
          ) : (
            <div className="slip-edit-form">
              {choice === '改路径' && (
                <input
                  className="field-input slip-edit-input"
                  aria-label="新的位置"
                  value={pathValue}
                  onChange={(event) => setPathValue(event.target.value)}
                />
              )}
              {choice === '改参数' && (
                <input
                  className="field-input slip-edit-input"
                  aria-label="新的命令"
                  value={paramValue}
                  onChange={(event) => setParamValue(event.target.value)}
                />
              )}
              {choice === '缩小到指定文件' &&
                (card.paths.length > 0 ? (
                  <ul className="slip-edit-files">
                    {card.paths.map((path) => (
                      <li key={path}>
                        <label>
                          <input
                            type="checkbox"
                            checked={files.includes(path)}
                            onChange={(event) =>
                              setFiles(
                                event.target.checked
                                  ? [...files, path]
                                  : files.filter((item) => item !== path),
                              )
                            }
                          />
                          <span title={path}>{shortPath(path)}</span>
                        </label>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="slip-edit-hint">这一步没有列出文件</p>
                ))}
              <p className="slip-edit-hint">这次先不批，成员按你改的重新申请，还要你批</p>
              <div className="slip-edit-buttons">
                <button
                  type="button"
                  className="btn btn-primary"
                  disabled={busy || patchFor() === null}
                  onClick={() => {
                    const edit = patchFor();
                    if (edit !== null) {
                      void submitEdit(edit);
                    }
                  }}
                >
                  按这个重来
                </button>
                <button
                  type="button"
                  className="link-btn"
                  onClick={() => {
                    setChoice('');
                    setEditOpen(false);
                  }}
                >
                  不改了
                </button>
              </div>
            </div>
          )}
          {editError !== '' && (
            <p className="slip-error" role="alert">
              {editError}
              {lastEdit !== null && (
                <button
                  type="button"
                  className="link-btn"
                  onClick={() => void submitEdit(lastEdit)}
                >
                  重试
                </button>
              )}
            </p>
          )}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
