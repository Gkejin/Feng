/**
 * 任务中心「已结束 → 审批记录」：每张定下来的卡一行，写定成什么、谁提的、什么时候、谁批的、理由；
 * 先列 20 张，底下「再看更早的」每次多 20 张，没有更多时不出这个按钮。
 */
import { dayLabel, type ApprovalCard } from '@host';

/** 一页几张：先列这么多，「再看更早的」每次再多这么多。 */
export const HISTORY_PAGE = 20;

const DECIDED: Readonly<Record<string, string>> = {
  approved: '已批准',
  rejected: '已拒绝',
  auto: '自动放行',
  withdrawn: '已取消',
  expired: '已失效',
};
/** 没登记的审批状态不把英文状态码露给人看。 */
const DECIDED_OTHER = '已处理';

/** 行标题：「已批准：删除旧的构建目录」。 */
export function historyTitle(card: Pick<ApprovalCard, 'status' | 'title'>): string {
  return `${DECIDED[card.status] ?? DECIDED_OTHER}：${card.title}`;
}

/** 记下的批准人换成界面说法；存的值不动，老卡照样认。 */
const SHOWN_APPROVER: Readonly<Record<string, string>> = {
  管家: '主会话', // 文案检查：放行（后端记的旧批准人）
  主助手: '主会话', // 文案检查：放行（后端记的旧批准人）
};

/**
 * 谁批的：界面点的记成「用户」或「你」，都写「你」；主会话代批（后端记的是旧叫法）写「主会话」，
 * 只读自动放行写「自动放行」，别的批准人照记下的写。撤回、失效的卡和加这一项之前的旧卡没有记，不写。
 */
export function decidedByText(decidedBy: string | undefined): string {
  const who = (decidedBy ?? '').trim();
  if (who === '') return '';
  return `谁批的：${who === '用户' ? '你' : (SHOWN_APPROVER[who] ?? who)}`;
}

/** 行尾那行小字：提出人 · 时间 · 谁批的 · 理由，空的不写。 */
export function historyMeta(
  card: Pick<ApprovalCard, 'memberId' | 'updatedAt' | 'decidedBy' | 'reason'>,
  nameOf: (memberId: string) => string,
  now: number,
): string {
  return [
    nameOf(card.memberId),
    dayLabel(card.updatedAt, now),
    decidedByText(card.decidedBy),
    card.reason,
  ]
    .filter((part) => part !== '')
    .join(' · ');
}

/**
 * 这一屏列哪些、还有没有更早的：传进来的是按新到旧多取一张的卡（要列 shown 张就取 shown + 1 张），
 * 多出来那张只用来判断有没有更早的。
 */
export function historyPage<T>(
  cards: readonly T[],
  shown: number,
): { readonly rows: readonly T[]; readonly more: boolean } {
  return { rows: cards.slice(0, shown), more: cards.length > shown };
}
