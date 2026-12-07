/**
 * 任务中心「等你处理」里的审批卡点了去哪：有对话号的跳到那段对话、时间线里定位那一步；
 * 守卫、撤回这类卡没有对话号，时间线里也没有那一步，就在这一行下面就地展开签条，再点收起。
 */

interface CardLike {
  readonly conversationId: string;
}

export type CardTarget = 'jump' | 'expand';

export function cardTarget(card: CardLike): CardTarget {
  return card.conversationId.trim() === '' ? 'expand' : 'jump';
}

/** 就地展开的是哪一张：点同一张收起，点另一张换成那一张（同一时刻只展开一张）。 */
export function toggleOpen(current: string, approvalId: string): string {
  return current === approvalId ? '' : approvalId;
}
