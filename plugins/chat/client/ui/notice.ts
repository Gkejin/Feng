/**
 * 时间线提示行：哪些行按提示行显示，提示行尾要不要给一个直达设置的按钮、按钮叫什么、落到哪一项。
 */
import { asDict, text, type TimelineItem } from '@host';

/** 按提示行显示的几种：切设置、对话压缩、挡活、成员出错。 */
const NOTICE_ROLES: ReadonlySet<string> = new Set([
  'config',
  'compaction',
  'concurrency',
  'member_error',
]);

/** 这一行按提示行显示，不当成员说的话。 */
export function isNoticeRole(role: string): boolean {
  return NOTICE_ROLES.has(role);
}

/** 成员出错时群后端带来的设置位置，对应按钮上的叫法；没列的位置统称「去设置」。 */
const SETTING_LABEL: Readonly<Record<string, string>> = {
  'models.services': '去设置 > 模型服务',
};

/** 提示行尾的按钮：叫什么、打开设置后落到哪一项。 */
export interface NoticeAction {
  readonly label: string;
  readonly targetId: string;
}

/**
 * 提示行尾给不给去设置的按钮：挡活的直达那个成员的上限或休息时段；
 * 成员出错且带了 settingTarget 的直达那一节（目前只有模型服务）；别的不给。
 */
export function noticeAction(item: TimelineItem): NoticeAction | null {
  const detail = asDict(item.detail);
  if (item.role === 'concurrency') {
    const memberId = text(detail['memberId']);
    if (memberId === '') return null;
    // 挡活提示有两种：并发满了去改上限，在休息去改休息时段。
    const resting = text(detail['kind']) === 'rest';
    return resting
      ? { label: '去改休息时间', targetId: `dispatch.${memberId}.rest` }
      : { label: '去改同时最多干几件', targetId: `dispatch.${memberId}.limit` };
  }
  if (item.role === 'member_error') {
    const target = text(detail['settingTarget']);
    if (target === '') return null;
    return { label: SETTING_LABEL[target] ?? '去设置', targetId: target };
  }
  return null;
}
