import { describe, expect, it } from 'vitest';
import {
  activityState,
  applyActivityEvent,
  compactCountIn,
  memberSessionKey,
  noUsageIn,
  noUsageMembersOf,
  ofConversation,
  usageRowIn,
} from '../../host/kit/activity-store';

// 右栏「对话概览」只看中栏正在看的那段对话：群后端给每个成员在每段对话里各开一条会话，
// 会话号写成「对话号~成员编号」，环境、用量、压缩记录都按这个号记。
// 单测跑在 node 环境里，钩子读不到客户端快照，这里照钩子同一条路读 store 再取。
const A = 'conv-a';
const B = 'conv-b';
const CODE = 'claude-code';
const FAKE = 'fake-member';

function env(conversationId: string, memberId: string, cwd: string, at: number) {
  return {
    sessionId: memberSessionKey(conversationId, memberId),
    cwd,
    model: 'opus',
    permissionMode: 'plan',
    at,
  };
}

function usage(used: number, size: number, tokenReported = true) {
  return {
    used,
    size,
    cost: null,
    currency: '',
    estimated: false,
    tokenReported,
    day: '2026-12-09',
  };
}

/** 两段对话：A 里两个成员都干过活，fake-member 没报 token 数；B 里只有 claude-code，压缩过两次。 */
function pushTwoConversations(): void {
  applyActivityEvent('groups/state', {
    state: {
      env: { [CODE]: env(B, CODE, 'C:/b', 300), [FAKE]: env(A, FAKE, 'C:/fake', 200) },
      envBySession: {
        [CODE]: {
          [memberSessionKey(A, CODE)]: env(A, CODE, 'C:/a', 100),
          [memberSessionKey(B, CODE)]: env(B, CODE, 'C:/b', 300),
        },
        [FAKE]: { [memberSessionKey(A, FAKE)]: env(A, FAKE, 'C:/fake', 200) },
      },
      usage: {
        byMember: { [CODE]: usage(9000, 10000), [FAKE]: usage(0, 0, false) },
        bySession: {
          [CODE]: {
            [memberSessionKey(A, CODE)]: usage(1000, 10000),
            [memberSessionKey(B, CODE)]: usage(9000, 10000),
          },
          [FAKE]: { [memberSessionKey(A, FAKE)]: usage(0, 0, false) },
        },
        context: [
          { id: 'k-1', memberId: CODE, sessionId: memberSessionKey(A, CODE), at: 1 },
          { id: 'k-2', memberId: CODE, sessionId: memberSessionKey(B, CODE), at: 2 },
          { id: 'k-3', memberId: CODE, sessionId: memberSessionKey(B, CODE), at: 3 },
          // 同一条压缩记两遍：按编号只算一次，跟状态栏那份同一个口径。
          { id: 'k-3', memberId: CODE, sessionId: memberSessionKey(B, CODE), at: 3 },
        ],
      },
    },
  });
}

describe('右栏按对话取数：会话号', () => {
  it('和群后端同一个写法：对话号~成员编号', () => {
    expect(memberSessionKey(A, CODE)).toBe('conv-a~claude-code');
  });
});

describe('右栏按对话取数：工作环境', () => {
  it('取哪段对话只得那段里成员的环境', () => {
    pushTwoConversations();
    const bySession = activityState().envBySession;

    const inA = ofConversation(bySession, A);
    expect(Object.keys(inA).sort()).toEqual([CODE, FAKE]);
    expect(inA[CODE]?.cwd).toBe('C:/a');
    const inB = ofConversation(bySession, B);
    expect(Object.keys(inB)).toEqual([CODE]);
    expect(inB[CODE]?.cwd).toBe('C:/b');
  });

  it('临时新对话没有对话号，一个成员都不列；没干过活的对话也是空的', () => {
    pushTwoConversations();
    const bySession = activityState().envBySession;

    expect(ofConversation(bySession, '')).toEqual({});
    expect(ofConversation(bySession, 'conv-quiet')).toEqual({});
  });

  it('后来的群状态没带按对话的环境就清空，不留上一份', () => {
    pushTwoConversations();
    applyActivityEvent('groups/state', { state: { groups: [] } });

    expect(ofConversation(activityState().envBySession, A)).toEqual({});
  });
});

describe('右栏按对话取数：对话容量', () => {
  it('用量只取这段对话的，没报 token 数的成员也只在这段里列', () => {
    pushTwoConversations();
    const state = activityState();

    expect(ofConversation(state.usageBySession, A)[CODE]?.used).toBe(1000);
    expect(ofConversation(state.usageBySession, B)[CODE]?.used).toBe(9000);
    expect(noUsageMembersOf(state.noUsageSessions, A)).toEqual([FAKE]);
    expect(noUsageMembersOf(state.noUsageSessions, B)).toEqual([]);
    expect(noUsageMembersOf(state.noUsageSessions, '')).toEqual([]);
  });

  it('用量卡传了对话号只算这段；状态栏浮层不传，照旧看成员全部的', () => {
    pushTwoConversations();
    const state = activityState();

    expect(usageRowIn(state, CODE, A)?.used).toBe(1000);
    expect(usageRowIn(state, CODE, null)?.used).toBe(9000);
    expect(usageRowIn(state, FAKE, B)).toBeUndefined();
    expect(noUsageIn(state, FAKE, A)).toBe(true);
    expect(noUsageIn(state, FAKE, B)).toBe(false);
    expect(noUsageIn(state, FAKE, null)).toBe(true);
  });

  it('压缩次数按对话分开数，同一编号只算一次；不传对话号是成员全部的', () => {
    pushTwoConversations();
    const state = activityState();

    expect(compactCountIn(state, CODE, A)).toBe(1);
    expect(compactCountIn(state, CODE, B)).toBe(2);
    expect(compactCountIn(state, CODE, 'conv-quiet')).toBe(0);
    expect(compactCountIn(state, CODE, null)).toBe(3);
  });
});
