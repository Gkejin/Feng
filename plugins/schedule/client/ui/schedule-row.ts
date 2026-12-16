/**
 * 列表一行放什么（走查 80）：左边做什么（有名字用名字），右边几点（「每天 9:00」）、派给谁的头像、
 * 上次跑没跑成的状态点和启用开关。时区一律不写：按本机算的不用写，老条目存的时区也只照着算、不露名字。
 * 下一次什么时候跑、补不补做这些不挂在行上，点开那一条才看得到。
 */
import { nextRunLabel, REGISTRY_MEMBERS } from '@host';
import { cronText } from './cron-text';
import { lastRunState, type LastRunState } from './run-history';
import type { ScheduleItem } from './schedule-data';

export const NO_TEXT_TITLE = '（没写做什么）';

export interface RowView {
  /** 行上的标题：有名字用名字，没名字用「到点做什么」那句。 */
  readonly title: string;
  /** 标题的悬停提示：有名字时给「做什么」全文，没名字时给全文（行上一行放不下会省略）。 */
  readonly titleHint: string;
  /** 「每天 9:00」；认不出的写「自定义时间」。 */
  readonly when: string;
  /** 认不出的原写法，放悬停；认得出是空串。 */
  readonly whenRaw: string;
  readonly memberName: string;
  readonly status: LastRunState;
  /** 点开那一条才看的下一次：「明天 09:00」或「已暂停」。 */
  readonly next: string;
}

/** 成员名字：名单里查不到（被移走）写「未知成员」，跟界面别处同一个说法，不露内部编号。 */
export function memberName(id: string): string {
  return REGISTRY_MEMBERS.find((member) => member.id === id)?.name ?? '未知成员';
}

/** 行上的时间：认得出的写人话，认不出的写「自定义时间」，原来的写法放悬停。 */
export function whenOf(cron: string): { readonly text: string; readonly raw: string } {
  const raw = cron.trim();
  if (raw === '') return { text: '自定义时间', raw: '' };
  const text = cronText(raw);
  return text === raw ? { text: '自定义时间', raw } : { text, raw: '' };
}

/** 下一次：暂停着写「已暂停」，排不出来请人看一眼时间写法。 */
export function nextText(item: ScheduleItem, now: number): string {
  if (item.paused) return '已暂停';
  if (Number.isNaN(item.nextRun)) return '排不出来，从更多里点「改」看一眼时间';
  return nextRunLabel(item.nextRun, now);
}

export function rowView(item: ScheduleItem, now: number): RowView {
  const text = item.text.trim();
  const title = item.name !== '' ? item.name : text !== '' ? text : NO_TEXT_TITLE;
  const when = whenOf(item.cron);
  return {
    title,
    titleHint: text,
    when: when.text,
    whenRaw: when.raw,
    memberName: memberName(item.memberId),
    status: lastRunState(item, now),
    next: nextText(item, now),
  };
}
