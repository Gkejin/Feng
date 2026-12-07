import { describe, expect, it } from 'vitest';
import {
  APPROVAL_GONE,
  CENTER_APPROVAL_FOCUS,
  openApprovalPlan,
  runOpenApproval,
} from './open-approval';

const card = (approvalId: string, conversationId: string) => ({ approvalId, conversationId });
const cards = [card('a-chat', 's1'), card('wt-undo-u1-x', '')];

function fakeDeps() {
  const calls: string[] = [];
  return {
    calls,
    deps: {
      openPage: () => {
        calls.push('page');
        return true;
      },
      focus: (target: string) => calls.push(`focus ${target}`),
      jump: (target: { approvalId: string }) => calls.push(`jump ${target.approvalId}`),
    },
  };
}

describe('别的插件叫任务中心定位某张审批卡', () => {
  it('有对话号的照旧跳到那段对话，不开整页', () => {
    const { calls, deps } = fakeDeps();
    expect(runOpenApproval(deps, cards, 'a-chat')).toBe(true);
    expect(calls).toEqual(['jump a-chat']);
  });

  it('没有对话号的开整页、交给「等你处理」就地展开', () => {
    const { calls, deps } = fakeDeps();
    expect(runOpenApproval(deps, cards, 'wt-undo-u1-x')).toBe(true);
    expect(calls).toEqual(['page', `focus ${CENTER_APPROVAL_FOCUS}wt-undo-u1-x`]);
  });

  it('待批里找不到（已经批完）也开整页，由整页写那句话', () => {
    const { calls, deps } = fakeDeps();
    runOpenApproval(deps, cards, 'gone');
    expect(calls).toEqual(['page', `focus ${CENTER_APPROVAL_FOCUS}gone`]);
    expect(openApprovalPlan(cards, 'gone')).toEqual({ kind: 'gone' });
    expect(APPROVAL_GONE).toBe('这张卡已经处理过了');
  });

  it('整页那边按同一套判断：没有对话号的展开，有的跳', () => {
    expect(openApprovalPlan(cards, 'wt-undo-u1-x')).toEqual({ kind: 'expand' });
    expect(openApprovalPlan(cards, 'a-chat')).toEqual({ kind: 'jump', card: cards[0] });
  });
});
