import type { ScheduleView } from '@feng/contracts';
import { failureText, isScheduleFailureNotice, type CommandOutcome } from './command-result';

/**
 * 定时任务每一条的「错过补跑」档位：列表里怎么说、切换按钮切到哪一档、等切换结果怎么认。
 * 两档的叫法和新建表单里的一致：醒来补做最近一次、不补，等下一次。
 */

export type CatchUp = ScheduleView['catchUp'];

/** 两档的叫法，新建表单和列表共用。 */
export const CATCH_UP_LABELS: Readonly<Record<CatchUp, string>> = {
  latest: '醒来补做最近一次',
  skip: '不补，等下一次',
};

/** 列表那一行里的说法。 */
export function catchUpText(catchUp: CatchUp): string {
  return `错过了${CATCH_UP_LABELS[catchUp]}`;
}

/** 点一下切到的另一档。 */
export function otherCatchUp(catchUp: CatchUp): CatchUp {
  return catchUp === 'latest' ? 'skip' : 'latest';
}

/** 切换按钮上的字：写切过去以后是什么样。 */
export function catchUpSwitchLabel(catchUp: CatchUp): string {
  return otherCatchUp(catchUp) === 'skip' ? '改成不补' : '改成补做';
}

/** 发出去、还在等结果的切换命令。 */
export interface CatchUpCommand {
  readonly key: string;
  readonly op: 'schedule-set-catchup';
  readonly id: string;
  readonly target: CatchUp;
  readonly failText: string;
}

export const CATCH_UP_FAIL_TEXT = '没能改错过补跑的设置';

export function startCatchUp(id: string, current: CatchUp): CatchUpCommand {
  return {
    key: `catchup:${id}`,
    op: 'schedule-set-catchup',
    id,
    target: otherCatchUp(current),
    failText: CATCH_UP_FAIL_TEXT,
  };
}

/** 清单推来时：那一条换到了目标档就算成了；条目没了也算没成；还没换接着等（回 null）。 */
export function catchUpOutcomeFromState(
  command: CatchUpCommand,
  schedules: readonly ScheduleView[],
): CommandOutcome | null {
  const entry = schedules.find((item) => item.id === command.id);
  if (entry === undefined) {
    return { ok: false, text: failureText(command.failText, '这一条已经不在了') };
  }
  return entry.catchUp === command.target ? { ok: true } : null;
}

/** 等结果时来了定时任务报错：就是这条没成，原因照提示写。 */
export function catchUpOutcomeFromNotice(
  command: CatchUpCommand,
  notice: { readonly kind: string; readonly message: string },
): CommandOutcome | null {
  return isScheduleFailureNotice(notice.kind)
    ? { ok: false, text: failureText(command.failText, notice.message) }
    : null;
}

/** 半分钟还认不出：不说没成，请人看一眼这一条现在写的是哪一档。 */
export const CATCH_UP_NO_REPLY_TEXT =
  '还没等到结果。看一眼这一条写的是补做还是不补，没变就再点一次';
