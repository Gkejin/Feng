/**
 * 删定时任务前确认：删了找不回来，算高档的破坏性操作，用确认框；按钮写清后果，
 * 默认焦点给「不删」，按回车不会误删。删没成的原因写在框里，框不关。
 */
import { Dialog } from '@host';

export function ScheduleDeleteDialog({
  title,
  busy,
  locked,
  problem,
  onCancel,
  onConfirm,
}: {
  readonly title: string;
  /** 删除正在等结果。 */
  readonly busy: boolean;
  /** 别的命令正在等结果，先不让删。 */
  readonly locked: boolean;
  readonly problem: string;
  readonly onCancel: () => void;
  readonly onConfirm: () => void;
}) {
  return (
    <Dialog.Root open onOpenChange={(open) => (open || busy ? undefined : onCancel())}>
      <Dialog.Portal>
        <Dialog.Overlay className="dialog-overlay" />
        <Dialog.Content
          className="dialog"
          role="alertdialog"
          aria-describedby="schedule-delete-what"
        >
          <Dialog.Title className="dialog-title">删除定时任务「{title}」？</Dialog.Title>
          <p id="schedule-delete-what">
            删除后到点不再派活，历次结果一起删掉；已经派出去的活和那几段对话不受影响。删了找不回来。
          </p>
          {problem === '' ? null : (
            <p className="field-error" role="alert">
              {problem}
            </p>
          )}
          <div className="dialog-actions">
            <button type="button" className="btn" autoFocus disabled={busy} onClick={onCancel}>
              不删
            </button>
            <button
              type="button"
              className="btn btn-danger"
              disabled={busy || locked}
              onClick={onConfirm}
            >
              {busy ? '正在删除…' : '删除这条定时任务'}
            </button>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
