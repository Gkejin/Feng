import { describe, expect, it } from 'vitest';
import type { ActivityItem } from '../../host/kit/activity-store';
import { firstTab, jumpsOnKey } from './inbox-view';

function item(id: string, kind: ActivityItem['kind'], read = false): ActivityItem {
  return {
    id,
    sessionId: 's-1',
    groupId: 'g-1',
    memberId: 'codex',
    kind,
    reason: '',
    message: '',
    at: 1,
    groupName: '',
    memberName: '',
    read,
  };
}

describe('通知浮层', () => {
  it('打开时落在第一个有没看过条目的页签；都看过了落在「等你回复」', () => {
    expect(firstTab([item('a', 'new_reply'), item('b', 'progress')])).toBe('new_reply');
    expect(firstTab([item('a', 'waiting_reply', true), item('b', 'progress')])).toBe('progress');
    expect(firstTab([item('a', 'new_reply', true)])).toBe('waiting_reply');
  });

  it('条目自己有焦点时回车、空格才跳过去；焦点在里面的「看过了」上不跳', () => {
    expect(jumpsOnKey('Enter', true)).toBe(true);
    expect(jumpsOnKey(' ', true)).toBe(true);
    expect(jumpsOnKey('Enter', false)).toBe(false);
    expect(jumpsOnKey(' ', false)).toBe(false);
    expect(jumpsOnKey('a', true)).toBe(false);
  });
});
