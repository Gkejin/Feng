import { useState } from 'react';
import { clock, Icon, Popover, useRequiredService, RENDER_RUN_SEND, type SlotProps } from '@host';
import { useS19 } from './session';

type UserProps = SlotProps['timeline.user-actions'];

// 规格 01 第 82 行：后果写数量。对话条数取时间线里这句之后的条数；文件数要检查点带上改动清单，
// 这一期检查点还没有，文件那项先不写数（不编数字）。
function modesFor(laterCount: number) {
  return [
    {
      mode: 'code',
      name: '只还原文件',
      why: '这句之后改的文件回到原样，对话留着',
      action: '还原文件',
    },
    {
      mode: 'conversation',
      name: '只还原对话',
      why: `这句之后的 ${String(laterCount)} 条收起，文件不动`,
      action: `收起 ${String(laterCount)} 条`,
    },
    { mode: 'both', name: '文件和对话都还原', why: '两样都回到这句之前', action: '都还原' },
  ] as const;
}

/** 你说的话右上角：回到这句之前、改了重发。还原菜单选中后要给一次明确确认。 */
export function UserActions({ userId, at, isLast, laterCount, onEdit, onFork }: UserProps) {
  const send = useRequiredService(RENDER_RUN_SEND);
  const state = useS19();
  const [open, setOpen] = useState(false);
  const modes = modesFor(laterCount);
  const [picked, setPicked] = useState<ReturnType<typeof modesFor>[number] | null>(null);
  const [error, setError] = useState('');
  const latest = state.checkpoints[0]?.id ?? '';
  const note =
    isLast && state.restores.length > 0 ? state.restores[state.restores.length - 1] : null;
  const run = async (): Promise<void> => {
    if (picked === null || latest === '') {
      return;
    }
    setError('');
    try {
      await send.restore(latest, picked.mode);
      setOpen(false);
      setPicked(null);
    } catch (failure) {
      setError(
        '没能回到这句之前：' +
          (failure instanceof Error ? failure.message : String(failure)) +
          `。再点一次「${picked.action}」试试`,
      );
    }
  };
  return (
    <>
      <div className={open ? 'user-actions is-open' : 'user-actions'}>
        <Popover.Root open={open} onOpenChange={setOpen}>
          <Popover.Trigger asChild>
            <button
              type="button"
              className="icon-btn"
              aria-label="回到这句之前"
              title="回到这句之前"
            >
              <Icon name="undo" small />
            </button>
          </Popover.Trigger>
          <Popover.Portal>
            <Popover.Content
              className="popover restore-popover"
              side="bottom"
              align="end"
              sideOffset={8}
              collisionPadding={16}
            >
              <b className="restore-title">回到这句之前</b>
              {modes.map((mode) => (
                <div key={mode.mode} className="restore-choice">
                  <button type="button" className="restore-option" onClick={() => setPicked(mode)}>
                    <span>{mode.name}</span>
                    <small>{mode.why}</small>
                  </button>
                  {picked?.mode === mode.mode && (
                    <div className="restore-confirm">
                      <button type="button" className="btn" onClick={() => void run()}>
                        {mode.action}
                      </button>
                      <button
                        type="button"
                        className="link-btn"
                        autoFocus
                        onClick={() => setPicked(null)}
                      >
                        先不还原
                      </button>
                    </div>
                  )}
                </div>
              ))}
              {error !== '' && (
                <p className="restore-error" role="alert">
                  {error}
                </p>
              )}
              <Popover.Arrow className="popover-arrow" />
            </Popover.Content>
          </Popover.Portal>
        </Popover.Root>
        <button
          type="button"
          className="icon-btn"
          aria-label="改了重发"
          title="改了重发"
          onClick={onEdit}
        >
          <Icon name="pencil" small />
        </button>
        {onFork !== undefined && (
          <button
            type="button"
            className="icon-btn"
            aria-label="从这句分出去"
            title="从这句分出去"
            onClick={onFork}
          >
            <Icon name="branch" small />
          </button>
        )}
      </div>
      {note !== null && (
        <p className="entry-notice" data-kind="restore">
          你把文件还原到了 {clock(at)} 这句之前
        </p>
      )}
      <span hidden data-user-id={userId} />
    </>
  );
}
