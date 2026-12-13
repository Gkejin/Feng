import { describe, expect, it } from 'vitest';
import { parseStaleAlert, staleAlertText, withoutStaleAlert, withStaleAlert } from './stale-alert';

describe('群聊停滞提醒', () => {
  it('认出带对话编号的提醒，没编号或不是对象的不认', () => {
    expect(
      parseStaleAlert({
        type: 'groups/running-stale-alert',
        sessionId: 's1',
        memberId: 'fake-member',
        silentMs: 200_000,
      }),
    ).toEqual(['s1', { memberId: 'fake-member', silentMs: 200_000 }]);
    expect(parseStaleAlert({ conversationId: 's2', silentMs: -5 })).toEqual([
      's2',
      { memberId: '', silentMs: 0 },
    ]);
    expect(parseStaleAlert({ memberId: 'm1' })).toBeNull();
    expect(parseStaleAlert(null)).toBeNull();
    expect(parseStaleAlert(['s1'])).toBeNull();
  });

  it('同一条对话后来的盖掉先来的；收起没有的原样返回', () => {
    const one = withStaleAlert({}, 's1', { memberId: 'a', silentMs: 1 });
    const two = withStaleAlert(one, 's1', { memberId: 'b', silentMs: 2 });
    expect(two).toEqual({ s1: { memberId: 'b', silentMs: 2 } });
    expect(withoutStaleAlert(two, 's9')).toBe(two);
    expect(withoutStaleAlert(two, 's1')).toEqual({});
  });

  it('窄条那句按分钟说，不到 1 分钟按 1 分钟，没名字说成员', () => {
    expect(staleAlertText({ memberId: 'm', silentMs: 185_000 }, '风')).toBe(
      '风 3 分钟没有新进展，还在跑',
    );
    expect(staleAlertText({ memberId: '', silentMs: 0 }, '')).toBe('成员 1 分钟没有新进展，还在跑');
  });
});
