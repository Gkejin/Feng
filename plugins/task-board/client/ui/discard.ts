/**
 * 中断了的件点「丢掉」：派活收到取消就当场删掉原工作副本（目录连分支），没提交的半成品拿不回，
 * 「重新打开」也只能回到普通排队。所以丢掉前先在原地问一句，丢掉后不给撤销条（撤销救不回副本）。
 */
export const DISCARD_CONFIRM_TEXT =
  '丢掉会把中断前的工作副本连没提交的改动一起删掉，删了拿不回。确定丢掉？';
export const DISCARD_CONFIRM_YES = '确定丢掉';
export const DISCARD_CONFIRM_NO = '先不丢';

/** 点这个动作要不要先在原地确认一次：只有中断了的件的取消（丢掉）要。 */
export function needsDiscardConfirm(
  task: { readonly interrupted: unknown },
  kind: string,
): boolean {
  return kind === 'cancel' && Boolean(task.interrupted);
}

/** 取消成功后给不给撤销条：丢掉的副本已经删了，撤销回不到「中断了、能接着做」，不给。 */
export function undoAfterCancel(task: { readonly interrupted: unknown }): boolean {
  return !task.interrupted;
}
