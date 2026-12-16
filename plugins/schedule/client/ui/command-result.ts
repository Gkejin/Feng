import type { ScheduleItem } from './schedule-data';

/**
 * 定时任务的命令成没成：命令通道只回「送到了」，插件随后才写存档、派活。
 * 认的办法三条路，哪条先到算哪条：
 * - 插件的回执状态带 ok:false 和原因（立即跑一次没跑成、改的写法不对……）：就是没成，原因照写；
 * - 先来定时任务报错提示：也是没成，原因照提示写；
 * - 清单里看到这条命令的效果（多了一条、暂停了、多了一次运行、字段改过来了）：成了。
 */

export type ScheduleCommandOp =
  | 'schedule-add'
  | 'schedule-update'
  | 'schedule-pause'
  | 'schedule-resume'
  | 'schedule-run-now'
  | 'schedule-remove';

/** 改任务时发的字段，和后端 schedule-update 认的同名；只放改过的。 */
export interface SchedulePatch {
  readonly name?: string;
  readonly text?: string;
  readonly cron?: string;
  readonly timezone?: string;
  readonly memberId?: string;
  readonly catchUp?: ScheduleItem['catchUp'];
}

/** 发出去、还在等结果的那条命令。 */
export interface PendingCommand {
  /** 按钮忙不忙认这个：新建 add，改 update:<条目>，开关 toggle:<条目>，立即跑 run:<条目>，删除 remove:<条目>。 */
  readonly key: string;
  readonly op: ScheduleCommandOp;
  /** 对哪一条；新建时是空串。 */
  readonly id: string;
  /** 发命令时清单里已有的条目，新建靠它认出多出来的那条。 */
  readonly before: readonly string[];
  /** 发命令时这一条已有的运行记录，立即跑靠它认出多出来的那次。 */
  readonly beforeRuns: readonly string[];
  /** 改任务时改了哪些字段。 */
  readonly patch: SchedulePatch;
  /** 没成时那句的开头，比如「没能保存定时任务」。 */
  readonly failText: string;
}

/** 成了；或没成，带要写在表单里、那一条下面的整句。 */
export type CommandOutcome = { readonly ok: true } | { readonly ok: false; readonly text: string };

/** 等结果最多等多久：和命令通道一样等半分钟，到点还没认出来就请人看一眼清单。 */
export const COMMAND_REPLY_TIMEOUT_MS = 30_000;

function keyOf(op: ScheduleCommandOp, id: string): string {
  switch (op) {
    case 'schedule-add':
      return 'add';
    case 'schedule-update':
      return `update:${id}`;
    case 'schedule-run-now':
      return `run:${id}`;
    case 'schedule-remove':
      return `remove:${id}`;
    default:
      return `toggle:${id}`;
  }
}

export function startCommand(
  op: ScheduleCommandOp,
  id: string,
  schedules: readonly ScheduleItem[],
  failText: string,
  patch: SchedulePatch = {},
): PendingCommand {
  const entry = schedules.find((item) => item.id === id);
  return {
    key: keyOf(op, id),
    op,
    id,
    before: schedules.map((item) => item.id),
    beforeRuns: entry === undefined ? [] : entry.runs.map((run) => run.id),
    patch,
    failText,
  };
}

/** 没成那句：「没能保存定时任务：<原因>。再试一次」；原因末尾的句号不重复。 */
export function failureText(failText: string, reason: string): string {
  const trimmed = reason.trim().replace(/[。.！!；;，,\s]+$/u, '');
  return trimmed === '' ? `${failText}。再试一次` : `${failText}：${trimmed}。再试一次`;
}

/** 改过的字段在清单里都对上了没有；名字两头的空白后端会去掉，空名字存成没名字。 */
function patchApplied(entry: ScheduleItem, patch: SchedulePatch): boolean {
  if (patch.name !== undefined && entry.name !== patch.name.trim()) return false;
  if (patch.text !== undefined && entry.text !== patch.text) return false;
  if (patch.cron !== undefined && entry.cron !== patch.cron) return false;
  if (patch.timezone !== undefined && entry.timezone !== patch.timezone) return false;
  if (patch.memberId !== undefined && entry.memberId !== patch.memberId) return false;
  if (patch.catchUp !== undefined && entry.catchUp !== patch.catchUp) return false;
  return true;
}

/** 清单推来时：看到这条命令的效果就算成了，没看到就接着等（回 null）。 */
export function outcomeFromState(
  command: PendingCommand,
  schedules: readonly ScheduleItem[],
): CommandOutcome | null {
  const entry = schedules.find((item) => item.id === command.id);
  switch (command.op) {
    case 'schedule-add':
      return schedules.some((item) => !command.before.includes(item.id)) ? { ok: true } : null;
    case 'schedule-remove':
      return entry === undefined ? { ok: true } : null;
    case 'schedule-pause':
      return entry?.paused === true ? { ok: true } : null;
    case 'schedule-resume':
      return entry?.paused === false ? { ok: true } : null;
    case 'schedule-run-now':
      return entry?.runs.some((run) => !command.beforeRuns.includes(run.id)) === true
        ? { ok: true }
        : null;
    case 'schedule-update':
      if (entry === undefined) {
        return { ok: false, text: failureText(command.failText, '这一条已经不在了') };
      }
      return patchApplied(entry, command.patch) ? { ok: true } : null;
  }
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

/**
 * 插件的回执状态：带 ok:false 就是这条命令没成，原因照 error 写；不带的是办成了或主动播报，回 null 接着看清单。
 * 一次只等一条命令，所以等着的时候来的 ok:false 回执就是它的。
 */
export function outcomeFromReceipt(
  command: PendingCommand,
  state: { readonly ok?: unknown; readonly error?: unknown },
): CommandOutcome | null {
  if (state.ok !== false) return null;
  return {
    ok: false,
    text: failureText(command.failText, typeof state.error === 'string' ? state.error : ''),
  };
}

/**
 * 点「继续」时插件当场跑一次；这次没跑成时「继续」本身照样办成，插件只发一条
 * 「「…」已继续，…这次没跑」的运行提示。等着「继续」的结果时收到这种提示，记下来写在那一条下面。
 */
export function resumeNoteOf(
  command: PendingCommand,
  notice: { readonly kind: string; readonly message: string },
): string {
  return command.op === 'schedule-resume' &&
    notice.kind === 'schedule_running' &&
    notice.message.includes('已继续')
    ? notice.message
    : '';
}

/** 命令根本没送到（后台没连上、宿主拒了）。 */
export function outcomeFromError(command: PendingCommand, reason: string): CommandOutcome {
  return { ok: false, text: failureText(command.failText, reason) };
}

/** 等了半分钟还认不出成没成：不说「没成」，请人看一眼清单再决定要不要重来。 */
export function noReplyOutcome(command: PendingCommand): CommandOutcome {
  switch (command.op) {
    case 'schedule-add':
      return {
        ok: false,
        text: '还没等到保存的结果。看一眼清单：有这一条就点「取消」收起，没有就再点「保存」',
      };
    case 'schedule-update':
      return {
        ok: false,
        text: '还没等到保存的结果。看一眼这一条改过来没有，没改过来就再点「保存」',
      };
    case 'schedule-remove':
      return { ok: false, text: '还没等到删除的结果。这一条还在的话，再删一次' };
    case 'schedule-run-now':
      return {
        ok: false,
        text: '还没等到这次跑没跑起来。点开这一条看历次结果，没有新的一次就再点「立即跑一次」',
      };
    default:
      return { ok: false, text: '还没等到结果。看一眼这一条的开关，没变就再点一次' };
  }
}
