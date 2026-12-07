import { describe, expect, it } from 'vitest';
import { cardTarget, toggleOpen } from './approval-target';

const card = (approvalId: string, conversationId: string) => ({ approvalId, conversationId });

describe('任务中心「等你处理」里的审批卡点了去哪', () => {
  it('有对话号的跳到那段对话，没有的在这一行下面就地展开签条', () => {
    expect(cardTarget(card('a1', 's1'))).toBe('jump');
    expect(cardTarget(card('wt-undo-u1-x', ''))).toBe('expand');
    expect(cardTarget(card('a2', '  '))).toBe('expand');
  });

  it('点同一张收起，点另一张换成那一张', () => {
    expect(toggleOpen('', 'a1')).toBe('a1');
    expect(toggleOpen('a1', 'a1')).toBe('');
    expect(toggleOpen('a1', 'a2')).toBe('a2');
  });
});
