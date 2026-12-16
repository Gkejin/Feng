import { describe, expect, it } from 'vitest';
import { decidedCards, type ApprovalCard } from '@host';
import {
  decidedByText,
  HISTORY_PAGE,
  historyMeta,
  historyPage,
  historyTitle,
} from './approval-history';

// 任务中心「已结束 → 审批记录」：每行写出谁批的；先列 20 张，还有更早的才出「再看更早的」。
const nameOf = (memberId: string): string => (memberId === 'claude' ? 'Claude' : memberId);

describe('审批记录每行写谁批的', () => {
  it('界面点的（记成「用户」或「你」）写你，管家、自动放行照写', () => {
    expect(decidedByText('用户')).toBe('谁批的：你');
    expect(decidedByText('你')).toBe('谁批的：你');
    expect(decidedByText('管家')).toBe('谁批的：主会话');
    expect(decidedByText('主助手')).toBe('谁批的：主会话');
    expect(decidedByText('自动放行')).toBe('谁批的：自动放行');
  });

  it('旧卡、撤回和失效的卡没有记谁批的，不写', () => {
    expect(decidedByText(undefined)).toBe('');
    expect(decidedByText('')).toBe('');
    expect(historyMeta({ memberId: 'claude', updatedAt: 0, reason: '成员不等了' }, nameOf, 0)).toBe(
      'Claude · 成员不等了',
    );
  });

  it('提出人 · 时间 · 谁批的 · 理由，空的不写', () => {
    const now = new Date(2026, 11, 9, 10, 0).getTime();
    const at = new Date(2026, 11, 9, 9, 30).getTime();
    expect(
      historyMeta(
        { memberId: 'claude', updatedAt: at, decidedBy: '管家', reason: '' },
        nameOf,
        now,
      ),
    ).toMatch(/^Claude · .+ · 谁批的：主会话$/u);
  });

  it('行标题写定成什么，没登记的状态不露英文', () => {
    expect(historyTitle({ status: 'approved', title: '删除旧的构建目录' })).toBe(
      '已批准：删除旧的构建目录',
    );
    // 服务端将来多一种状态时界面还没登记：类型上不认识，运行时照样可能来。
    const unknown = 'odd-status' as unknown as ApprovalCard['status'];
    expect(historyTitle({ status: unknown, title: '推送' })).toBe('已处理：推送');
  });
});

describe('先列 20 张，能再看更早的', () => {
  function card(index: number, status = 'approved'): ApprovalCard {
    return {
      approvalId: `ap-${index}`,
      status,
      title: `第 ${index} 张`,
      updatedAt: 1000 + index,
    } as unknown as ApprovalCard;
  }

  /** 审批服务里的卡：每个会话一串，跟界面拿到的样子一样。 */
  function data(count: number) {
    const cards = Array.from({ length: count }, (_, index) => card(index));
    return {
      approvals: { 'session-a': [...cards, card(999, 'pending')] },
    } as unknown as Parameters<typeof decidedCards>[0];
  }

  it('超过 20 张时先列最新的 20 张，出「再看更早的」', () => {
    const page = historyPage(decidedCards(data(25), HISTORY_PAGE + 1), HISTORY_PAGE);
    expect(page.rows).toHaveLength(20);
    expect(page.rows[0]?.approvalId).toBe('ap-24');
    expect(page.more).toBe(true);
  });

  it('刚好 20 张时全列出来，不出按钮；待批的不算进记录', () => {
    const page = historyPage(decidedCards(data(20), HISTORY_PAGE + 1), HISTORY_PAGE);
    expect(page.rows).toHaveLength(20);
    expect(page.rows.some((row) => row.status === 'pending')).toBe(false);
    expect(page.more).toBe(false);
  });

  it('点一次多 20 张，到底了按钮就收掉', () => {
    const shown = HISTORY_PAGE * 2;
    const page = historyPage(decidedCards(data(25), shown + 1), shown);
    expect(page.rows).toHaveLength(25);
    expect(page.more).toBe(false);
  });
});
