/**
 * 新建、改定时任务的表单草稿：草稿从哪来（空的、例子、已有那条），存的时候发什么。
 * 改的时候只发改过的字段（后端 schedule-update 只改给了的），一项没改就不发。
 * 时间一律按本机：新建存 SCHEDULE_LOCAL_TIMEZONE；老条目存着别的时区的，改了时间才顺手换成本机，
 * 免得表单里写的「9:00」照旧按那个时区算；不改时间就不动它。
 */
import { SCHEDULE_LOCAL_TIMEZONE, type ScheduleCatchUpPolicy } from '@feng/contracts';
import { REGISTRY_MEMBERS } from '@host';
import type { SchedulePatch } from './command-result';
import { DEFAULT_CRON } from './cron-text';
import type { ScheduleItem } from './schedule-data';

export interface Draft {
  readonly name: string;
  readonly text: string;
  readonly memberId: string;
  readonly cron: string;
  readonly catchUp: ScheduleCatchUpPolicy;
}

const DEFAULT_MEMBER = REGISTRY_MEMBERS.find((member) => member.id === 'feng')?.id ?? 'feng';

/** 新建的默认：派给风、每天 9:00、错过了醒来补跑一次。 */
export const EMPTY_DRAFT: Draft = {
  name: '',
  text: '',
  memberId: DEFAULT_MEMBER,
  cron: DEFAULT_CRON,
  catchUp: 'latest',
};

/** 空清单时给的几个例子：点一下就带进新建表单，改改再存，不存成真条目。 */
export const EXAMPLES: readonly {
  readonly label: string;
  readonly draft: Draft;
}[] = [
  {
    label: '每天早上 9 点整理今日待办',
    draft: {
      ...EMPTY_DRAFT,
      name: '整理今日待办',
      text: '整理今天要做的事，列成一页待办',
      cron: '0 9 * * *',
    },
  },
  {
    label: '每周五下午 5 点汇总这周的文件',
    draft: {
      ...EMPTY_DRAFT,
      name: '周报',
      text: '汇总这周各成员交回的文件和结论，写成一页周报',
      cron: '0 17 * * 5',
    },
  },
];

export function draftOf(item: ScheduleItem): Draft {
  return {
    name: item.name,
    text: item.text,
    memberId: item.memberId,
    cron: item.cron,
    catchUp: item.catchUp,
  };
}

/** 能不能存：「做什么」和时间都得有字。 */
export function draftReady(draft: Draft): boolean {
  return draft.text.trim() !== '' && draft.cron.trim() !== '';
}

/** 新建发的字段。 */
export function addPayloadOf(draft: Draft): Record<string, unknown> {
  return {
    ...(draft.name.trim() === '' ? {} : { name: draft.name.trim() }),
    text: draft.text.trim(),
    memberId: draft.memberId,
    cron: draft.cron.trim(),
    timezone: SCHEDULE_LOCAL_TIMEZONE,
    sessionMode: 'new',
    catchUp: draft.catchUp,
  };
}

/** 改的时候发哪些：只放和原来不一样的；一项没改回空对象。 */
export function patchOf(item: ScheduleItem, draft: Draft): SchedulePatch {
  const name = draft.name.trim();
  const text = draft.text.trim();
  const cron = draft.cron.trim();
  const cronChanged = cron !== item.cron;
  return {
    ...(name === item.name ? {} : { name }),
    ...(text === item.text ? {} : { text }),
    ...(cronChanged ? { cron } : {}),
    ...(cronChanged && item.timezone !== SCHEDULE_LOCAL_TIMEZONE
      ? { timezone: SCHEDULE_LOCAL_TIMEZONE }
      : {}),
    ...(draft.memberId === item.memberId ? {} : { memberId: draft.memberId }),
    ...(draft.catchUp === item.catchUp ? {} : { catchUp: draft.catchUp }),
  };
}

/**
 * 单选组里按方向键换选：右、下选下一项，左、上选上一项，到头绕回；Home、End 选头尾。
 * 别的键回 null，交给浏览器照常处理（Tab 照样离开这一组）。
 */
export function stepChoice<T extends string>(
  options: readonly T[],
  current: T,
  key: string,
): T | null {
  if (options.length === 0) return null;
  const at = Math.max(0, options.indexOf(current));
  switch (key) {
    case 'ArrowRight':
    case 'ArrowDown':
      return options[(at + 1) % options.length] ?? null;
    case 'ArrowLeft':
    case 'ArrowUp':
      return options[(at - 1 + options.length) % options.length] ?? null;
    case 'Home':
      return options[0] ?? null;
    case 'End':
      return options[options.length - 1] ?? null;
    default:
      return null;
  }
}
