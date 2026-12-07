/**
 * 时间线上成员没回话那行（出错、程序退出）的「重发这句」：找出它没回的那句原话再发一遍。
 * 原话取出错行前面最近一条发给这个成员的用户消息（群后端在 detail.to 记了实际发给谁，
 * 暂停时存起来的记在 detail.paused）。
 * 原话没点名：前面补上「@成员编号」，免得默认对象换了发错人；补的点名后端会从正文里去掉。
 * 原话点了好几个成员：照原样会发给所有人，不给按钮。找不到原话也不给。
 */
import { asDict, text, type TimelineItem } from '@host';

function ids(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((entry): entry is string => typeof entry === 'string')
    : [];
}

/** 回要重发的那句；不该给按钮时回 null。 */
export function resendTextOf(items: readonly TimelineItem[], error: TimelineItem): string | null {
  if (error.role !== 'member_error') return null;
  const memberId = text(asDict(error.detail)['memberId']);
  if (memberId === '') return null;
  const at = items.findIndex((entry) => entry.id === error.id);
  const before = at < 0 ? [] : items.slice(0, at);
  let original: TimelineItem | undefined;
  for (let index = before.length - 1; index >= 0 && original === undefined; index -= 1) {
    const entry = before[index];
    if (entry?.role !== 'user') continue;
    const detail = asDict(entry.detail);
    if (ids(detail['to']).includes(memberId) || ids(detail['paused']).includes(memberId)) {
      original = entry;
    }
  }
  if (original === undefined) return null;
  const body = original.text.trim();
  if (body === '') return null;
  if (!body.includes('@')) return `@${memberId} ${body}`;
  const detail = asDict(original.detail);
  const recipients = new Set([...ids(detail['to']), ...ids(detail['paused'])]);
  return recipients.size === 1 ? body : null;
}
