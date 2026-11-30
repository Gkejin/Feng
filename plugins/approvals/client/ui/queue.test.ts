import { describe, expect, it } from 'vitest';
import { cardFor, decidedCards, EMPTY_APPROVALS, pendingCards } from '@host';
import { applyApprovalEvent } from './queue';

function card(id: string, status: string, at: number, conversationId = 's-1') {
  return {
    approvalId: id,
    status,
    category: 'delete',
    command: 'rm -rf build',
    paths: ['C:/work/copy/build'],
    workCopy: 'C:/work/copy',
    why: 'Claude Code要删除：删除旧的构建目录 build',
    memberId: 'claude',
    conversationId,
    createdAt: at,
    updatedAt: at,
  };
}

describe('审批队列', () => {
  it('按队列会话收卡；等批准的新卡在上，定下来的另列', () => {
    let data = applyApprovalEvent(EMPTY_APPROVALS, {
      type: 'approvals/state',
      pluginId: 'approvals',
      state: { sessionId: 's-1~claude', queue: [card('a', 'pending', 1), card('b', 'pending', 2)] },
    });
    data = applyApprovalEvent(data, {
      type: 'approvals/state',
      pluginId: 'approvals',
      state: { sessionId: 's-2~codex', queue: [card('c', 'rejected', 3, 's-2')] },
    });
    expect(pendingCards(data).map((entry) => entry.approvalId)).toEqual(['b', 'a']);
    expect(decidedCards(data).map((entry) => entry.approvalId)).toEqual(['c']);
    expect(cardFor(data, 'a')).toMatchObject({ queueId: 's-1~claude', category: 'delete' });
  });

  it('规则自动放行的、成员进程退出后失效的，也算定下来，进「最近定下的」', () => {
    const data = applyApprovalEvent(EMPTY_APPROVALS, {
      type: 'approvals/state',
      pluginId: 'approvals',
      state: {
        sessionId: 's-1~claude',
        queue: [card('a', 'auto', 1), card('b', 'expired', 2), card('c', 'pending', 3)],
      },
    });
    expect(pendingCards(data).map((entry) => entry.approvalId)).toEqual(['c']);
    expect(decidedCards(data).map((entry) => [entry.approvalId, entry.status])).toEqual([
      ['b', 'expired'],
      ['a', 'auto'],
    ]);
  });

  it('别的事件、没有会话号的队列都原样返回', () => {
    expect(applyApprovalEvent(EMPTY_APPROVALS, { type: 'groups/state' })).toBe(EMPTY_APPROVALS);
    expect(
      applyApprovalEvent(EMPTY_APPROVALS, { type: 'approvals/state', state: { queue: [] } }),
    ).toBe(EMPTY_APPROVALS);
  });
});
