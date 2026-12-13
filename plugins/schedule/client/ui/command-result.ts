import type { ScheduleView } from '@feng/contracts';

/**
 * 定时任务的命令成没成：命令通道只回「送到了」，插件随后才写存档。
 * 没成时插件先推一条定时任务提示（带原因），再推清单；成了只推清单。
 * 所以这里按「等着的那条命令」认：先来定时任务提示就是没成，清单里看到效果就是成了。
 */

export type ScheduleCommandOp =
  'schedule-add' | 'schedule-pause' | 'schedule-resume' | 'schedule-remove';

/** 发出去、还在等结果的那条命令。 */
export interface PendingCommand {
  /** 按钮忙不忙认这个：新建是 add，暂停和继续是 toggle:<条目>，删除是 remove:<条目>。 */
  readonly key: string;
  readonly op: ScheduleCommandOp;
  /** 对哪一条；新建时是空串。 */
  readonly id: string;
  /** 发命令时清单里已有的条目，新建靠它认出多出来的那条。 */
  readonly before: readonly string[];
  /** 没成时那句的开头，比如「没能保存定时任务」。 */
  readonly failText: string;
}

/** 成了；或没成，带要写在表单里、那一条下面的整句。 */
export type CommandOutcome = { readonly ok: true } | { readonly ok: false; readonly text: string };

/** 等结果最多等多久：和命令通道一样等半分钟，到点还没认出来就请人看一眼清单。 */
export const COMMAND_REPLY_TIMEOUT_MS = 30_000;

export function startCommand(
  op: ScheduleCommandOp,
  id: string,
  schedules: readonly ScheduleView[],
  failText: string,
): PendingCommand {
  const key =
    op === 'schedule-add' ? 'add' : op === 'schedule-remove' ? `remove:${id}` : `toggle:${id}`;
  return { key, op, id, before: schedules.map((entry) => entry.id), failText };
}

/** 没成那句：「没能保存定时任务：<原因>。再试一次」；原因末尾的句号不重复。 */
export function failureText(failText: string, reason: string): string {
  const trimmed = reason.trim().replace(/[。.！!；;，,\s]+$/u, '');
  return trimmed === '' ? `${failText}。再试一次` : `${failText}：${trimmed}。再试一次`;
}

/** 清单推来时：看到这条命令的效果就算成了，没看到就接着等（回 null）。 */
export function outcomeFromState(
  command: PendingCommand,
  schedules: readonly ScheduleView[],
): CommandOutcome | null {
  const entry = schedules.find((item) => item.id === command.id);
  const done =
    command.op === 'schedule-add'
      ? schedules.some((item) => !command.before.includes(item.id))
      : command.op === 'schedule-pause'
        ? entry?.paused === true
        : command.op === 'schedule-resume'
          ? entry?.paused === false
          : entry === undefined;
  return done ? { ok: true } : null;
}

/** 定时任务插件报错的两种提示；别的提示（派活暂停、额度之类）跟这条命令无关。 */
export function isScheduleFailureNotice(kind: string): boolean {
  return kind === 'schedule_error' || kind === 'schedule_storage';
}

/** 提示推来时：等着结果的时候来了定时任务报错，就是这条没成，原因照提示写。 */
export function outcomeFromNotice(
  command: PendingCommand,
  notice: { readonly kind: string; readonly message: string },
): CommandOutcome | null {
  return isScheduleFailureNotice(notice.kind)
    ? { ok: false, text: failureText(command.failText, notice.message) }
    : null;
}

/** 命令根本没送到（后台没连上、宿主拒了）。 */
export function outcomeFromError(command: PendingCommand, reason: string): CommandOutcome {
  return { ok: false, text: failureText(command.failText, reason) };
}

/** 等了半分钟还认不出成没成：不说「没成」，请人看一眼清单再决定要不要重来。 */
export function noReplyOutcome(command: PendingCommand): CommandOutcome {
  const text =
    command.op === 'schedule-add'
      ? '还没等到保存的结果。看一眼下面的清单：有这一条就点「取消」收起，没有就再点「保存」'
      : command.op === 'schedule-remove'
        ? '还没等到删除的结果。这一条还在的话，再点一次「删除」'
        : '还没等到结果。看一眼这一条现在是暂停还是在跑，没变就再点一次';
  return { ok: false, text };
}
