/** 通知浮层的两处判断：打开时落在哪个页签、条目上按哪些键跳过去。 */
import type { ActivityItem, InboxKind } from '../../host/kit/activity-store';

/** 三个页签的先后。 */
export const INBOX_KINDS: readonly InboxKind[] = ['waiting_reply', 'new_reply', 'progress'];

/**
 * 打开时落在第一个有没看过条目的页签，别停在上次看的空栏；都看过了落在「等你回复」。
 * 点按钮打开和命令面板「通知」打开走同一套。
 */
export function firstTab(items: readonly ActivityItem[]): InboxKind {
  return (
    INBOX_KINDS.find((kind) => items.some((item) => !item.read && item.kind === kind)) ??
    'waiting_reply'
  );
}

/**
 * 条目上按回车或空格跳过去；只认条目自己有焦点的时候。
 * 焦点在条目里的「看过了」按钮上时，这两个键是按那个按钮，不能冒泡上来变成跳转。
 */
export function jumpsOnKey(key: string, onItemItself: boolean): boolean {
  return onItemItself && (key === 'Enter' || key === ' ');
}
