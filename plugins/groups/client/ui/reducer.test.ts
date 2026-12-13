import { describe, expect, it } from 'vitest';
import {
  currentSessionId,
  EMPTY_WORKSPACE,
  shownSessionId,
  type ApprovalCard,
  type TimelineItem,
  type WorkspaceData,
} from '@host';
import { applyEvent, mergeItems, pendingInGroup } from './reducer';

function item(partial: Partial<TimelineItem> & { id: string }): TimelineItem {
  return {
    sessionId: 's-1',
    memberId: 'claude',
    role: 'message',
    text: '',
    at: 1,
    seq: 1,
    round: 1,
    updatedAt: partial.at ?? 1,
    streaming: false,
    detail: {},
    ...partial,
  };
}

function groupsState(state: Record<string, unknown>, extra: Record<string, unknown> = {}) {
  return { type: 'groups/state', pluginId: 'groups', state, ...extra };
}

const BASE_STATE = {
  sessionId: 's-1',
  activeGroupId: 'g-1',
  groups: [
    {
      id: 'g-1',
      name: '文档站重构',
      roles: ['管家'],
      roster: [{ id: 'claude', name: 'Claude Code' }],
      createdAt: 1,
    },
  ],
  sessions: [{ id: 's-1', groupId: 'g-1', title: '重排导航', archived: false, updatedAt: 5 }],
  running: ['claude'],
  availableMembers: [{ id: 'claude', label: 'Claude Code' }],
  page: {
    messages: [
      {
        id: 'm-30',
        sessionId: 's-1',
        memberId: 'user',
        role: 'user',
        text: '你好',
        at: 30,
        seq: 30,
      },
    ],
    hasMore: true,
    nextCursor: 'cursor-30',
  },
};

describe('时间线条目合并', () => {
  it('按时刻和序号排好，同编号取更新的那份', () => {
    const merged = mergeItems(
      [item({ id: 'b', at: 2, seq: 2, text: '旧', updatedAt: 5 })],
      [
        item({ id: 'a', at: 1, seq: 1 }),
        item({ id: 'b', at: 2, seq: 2, text: '新', updatedAt: 6 }),
      ],
    );
    expect(merged.map((entry) => `${entry.id}${entry.text}`)).toEqual(['a', 'b新']);
  });

  it('晚到的旧版本不盖掉新版本', () => {
    const merged = mergeItems(
      [item({ id: 'b', text: '长了', updatedAt: 9 })],
      [item({ id: 'b', text: '短', updatedAt: 3 })],
    );
    expect(merged[0]?.text).toBe('长了');
  });

  it('同一毫秒里流式中的短版本后到，不盖掉长版本', () => {
    const merged = mergeItems(
      [item({ id: 'b', text: '我先看一下目录结构', updatedAt: 7, streaming: true })],
      [item({ id: 'b', text: '我先看', updatedAt: 7, streaming: true })],
    );
    expect(merged[0]?.text).toBe('我先看一下目录结构');
  });

  it('同一毫秒里写完的那份照样换上，流式的旧份也不把写完的换回去', () => {
    const done = mergeItems(
      [item({ id: 'b', text: '我先看一下目录结构', updatedAt: 7, streaming: true })],
      [item({ id: 'b', text: '我先看一下', updatedAt: 7, streaming: false })],
    );
    expect(done[0]?.streaming).toBe(false);
    expect(done[0]?.text).toBe('我先看一下');
    const back = mergeItems(done, [
      item({ id: 'b', text: '我先看一下目录', updatedAt: 7, streaming: true }),
    ]);
    expect(back[0]?.streaming).toBe(false);
  });

  it('同一毫秒里流式中更长的那份照常换上', () => {
    const merged = mergeItems(
      [item({ id: 'b', text: '我先看', updatedAt: 7, streaming: true })],
      [item({ id: 'b', text: '我先看一下', updatedAt: 7, streaming: true })],
    );
    expect(merged[0]?.text).toBe('我先看一下');
  });
});

describe('群状态', () => {
  it('读出群、成员名单、对话和最近一页', () => {
    const data = applyEvent(EMPTY_WORKSPACE, groupsState(BASE_STATE));
    expect(data.ready).toBe(true);
    expect(data.groups[0]?.members).toEqual([{ id: 'claude', label: 'Claude Code', onDuty: true }]);
    expect(data.availableMembers).toEqual([{ id: 'claude', label: 'Claude Code', onDuty: true }]);
    expect(data.running['s-1']).toEqual(['claude']);
    expect(data.timelines['s-1']).toMatchObject({
      loaded: true,
      hasMore: true,
      nextCursor: 'cursor-30',
    });
    expect(currentSessionId(data, 'g-1')).toBe('s-1');
  });

  it('后端存着的草稿只填界面还没见过的键：你刚打的字不被盖掉', () => {
    const first = applyEvent(
      EMPTY_WORKSPACE,
      groupsState({
        ...BASE_STATE,
        drafts: {
          's-1': { text: '上次没发的', attachments: [{ name: 'a.txt', path: 'D:\\a.txt' }] },
          'new:g-1': { text: '新对话里的' },
        },
      }),
    );
    expect(first.drafts['s-1']).toEqual({
      text: '上次没发的',
      attachments: [{ name: 'a.txt', path: 'D:\\a.txt' }],
    });
    expect(first.drafts['new:g-1']).toEqual({ text: '新对话里的', attachments: [] });
    const typed: WorkspaceData = {
      ...first,
      drafts: { ...first.drafts, 's-1': { text: '刚改过', attachments: [] } },
    };
    const later = applyEvent(
      typed,
      groupsState({ ...BASE_STATE, drafts: { 's-1': { text: '后端那份旧的' } } }),
    );
    expect(later.drafts['s-1']?.text).toBe('刚改过');
  });

  it('S29：读出全部暂停，输入框等待说明跟着状态走', () => {
    const paused = applyEvent(EMPTY_WORKSPACE, groupsState({ ...BASE_STATE, allPaused: true }));
    expect(paused.allPaused).toBe(true);
    const resumed = applyEvent(paused, groupsState({ ...BASE_STATE, allPaused: false }));
    expect(resumed.allPaused).toBe(false);
  });

  it('S29c：读出单成员暂停和恢复提示', () => {
    const data = applyEvent(
      EMPTY_WORKSPACE,
      groupsState({
        ...BASE_STATE,
        memberPauses: [{ memberId: 'claude', startedAt: 100, stoppedRounds: 1, blockedPrompts: 2 }],
        memberNotice: { id: 3, text: '停了不到 1 分钟。期间停下了 1 轮，其他成员照常干活。' },
      }),
    );
    expect(data.memberPauses['claude']).toEqual({
      memberId: 'claude',
      startedAt: 100,
      stoppedRounds: 1,
      blockedPrompts: 2,
    });
    expect(data.memberNotice).toEqual({
      id: 3,
      text: '停了不到 1 分钟。期间停下了 1 轮，其他成员照常干活。',
    });
  });

  it('往上翻到的那页并进来、游标往前挪；之后的最新页不把游标改回去', () => {
    let data = applyEvent(EMPTY_WORKSPACE, groupsState(BASE_STATE));
    data = applyEvent(
      data,
      groupsState(BASE_STATE, {
        page: {
          cursor: 'cursor-30',
          messages: [
            { id: 'm-1', sessionId: 's-1', memberId: 'user', role: 'user', at: 1, seq: 1 },
          ],
          hasMore: false,
          nextCursor: 'cursor-1',
        },
      }),
    );
    data = applyEvent(data, groupsState(BASE_STATE));
    expect(data.timelines['s-1']?.items.map((entry) => entry.id)).toEqual(['m-1', 'm-30']);
    expect(data.timelines['s-1']).toMatchObject({ hasMore: false, nextCursor: 'cursor-1' });
  });

  it('翻到头以后重开对话：回来的最新页不带游标，不把「没有更早的了」改回「还有」', () => {
    const latest = {
      cursor: '',
      messages: [{ id: 'm-30', sessionId: 's-1', memberId: 'user', role: 'user', at: 30, seq: 30 }],
      hasMore: true,
      nextCursor: 'cursor-30',
    };
    let data = applyEvent(EMPTY_WORKSPACE, groupsState(BASE_STATE, { page: latest }));
    data = applyEvent(
      data,
      groupsState(BASE_STATE, {
        page: {
          cursor: 'cursor-30',
          messages: [
            { id: 'm-1', sessionId: 's-1', memberId: 'user', role: 'user', at: 1, seq: 1 },
          ],
          hasMore: false,
          nextCursor: 'cursor-1',
        },
      }),
    );
    data = applyEvent(data, groupsState(BASE_STATE, { page: latest }));
    expect(data.timelines['s-1']?.items.map((entry) => entry.id)).toEqual(['m-1', 'm-30']);
    expect(data.timelines['s-1']).toMatchObject({ hasMore: false, nextCursor: 'cursor-1' });
  });

  it('最新一页跟手上的接不上（中间漏了一截）：改用这页的游标，往前翻才补得回来', () => {
    // 底稿自带一页最新消息，这里去掉，只看下面两页
    const bare = { ...BASE_STATE, page: {} };
    let data = applyEvent(
      EMPTY_WORKSPACE,
      groupsState(bare, {
        page: {
          cursor: '',
          messages: [
            { id: 'm-1', sessionId: 's-1', memberId: 'user', role: 'user', at: 1, seq: 1 },
          ],
          hasMore: false,
          nextCursor: 'cursor-1',
        },
      }),
    );
    data = applyEvent(
      data,
      groupsState(bare, {
        page: {
          cursor: '',
          messages: [
            { id: 'm-40', sessionId: 's-1', memberId: 'user', role: 'user', at: 40, seq: 40 },
          ],
          hasMore: true,
          nextCursor: 'cursor-40',
        },
      }),
    );
    expect(data.timelines['s-1']?.items.map((entry) => entry.id)).toEqual(['m-1', 'm-40']);
    expect(data.timelines['s-1']).toMatchObject({ hasMore: true, nextCursor: 'cursor-40' });
  });

  it('发送失败的提示留到下一次发送前，别的状态事件不把它冲掉', () => {
    let data = applyEvent(
      EMPTY_WORKSPACE,
      groupsState({ ...BASE_STATE, sendError: '这个群里还没有成员' }),
    );
    data = applyEvent(data, groupsState(BASE_STATE));
    expect(data.sendError).toBe('这个群里还没有成员');
  });

  it('当前对话取群里没归档、最近有动静的那个', () => {
    const data: WorkspaceData = {
      ...EMPTY_WORKSPACE,
      sessions: [
        { id: 'old', groupId: 'g-1', title: '', archived: false, updatedAt: 1 },
        { id: 'new', groupId: 'g-1', title: '', archived: false, updatedAt: 9 },
        { id: 'gone', groupId: 'g-1', title: '', archived: true, updatedAt: 20 },
      ],
    };
    expect(currentSessionId(data, 'g-1')).toBe('new');
    expect(currentSessionId(data, 'g-2')).toBe('');
  });
});

describe('时间线增量', () => {
  it('同一条回复越长越新，在回话的成员跟着更新', () => {
    let data = applyEvent(EMPTY_WORKSPACE, groupsState(BASE_STATE));
    const grow = (text: string, updatedAt: number, running: string[]) =>
      applyEvent(data, {
        type: 'groups/timeline',
        sessionId: 's-1',
        running,
        items: [
          {
            id: 'r1',
            sessionId: 's-1',
            memberId: 'claude',
            role: 'message',
            text,
            at: 40,
            seq: 40,
            updatedAt,
            streaming: true,
          },
        ],
      });
    data = grow('我先', 41, ['claude']);
    data = grow('我先看看', 42, []);
    const items = data.timelines['s-1']?.items ?? [];
    expect(items.at(-1)?.text).toBe('我先看看');
    expect(data.running['s-1']).toEqual([]);
  });
});

describe('群列表的待批件数', () => {
  it('只数这个群各对话里等批准的卡', () => {
    const data = applyEvent(EMPTY_WORKSPACE, groupsState(BASE_STATE));
    const pending = [
      { conversationId: 's-1' },
      { conversationId: 's-9' },
    ] as unknown as readonly ApprovalCard[];
    expect(pendingInGroup(data, pending, 'g-1')).toBe(1);
    expect(pendingInGroup(data, pending, 'g-2')).toBe(0);
  });
});

describe('S24 对话选择', () => {
  it('读入搜索结果，且别的事件不会把它清掉', () => {
    let data = applyEvent(
      EMPTY_WORKSPACE,
      groupsState(BASE_STATE, {
        matches: [{ id: 's-1', groupId: 'g-1', title: '重排导航', archived: false, updatedAt: 5 }],
      }),
    );
    expect(data.matches.map((session) => session.id)).toEqual(['s-1']);
    data = applyEvent(data, { type: 'groups/timeline', sessionId: 's-1', items: [] });
    expect(data.matches.map((session) => session.id)).toEqual(['s-1']);
  });

  it('显式选中的对话优先，临时新对话返回空串，否则跟随最近对话', () => {
    const base = applyEvent(EMPTY_WORKSPACE, groupsState(BASE_STATE));
    expect(shownSessionId(base)).toBe('s-1');
    const selected: WorkspaceData = { ...base, activeSessionId: 's-archived' };
    expect(shownSessionId(selected)).toBe('s-archived');
    const pending: WorkspaceData = { ...base, newSessionPending: true };
    expect(shownSessionId(pending)).toBe('');
  });
});

describe('后台换群时手上的对话跟着换', () => {
  const sessions = [
    {
      id: 's-old',
      groupId: 'g-old',
      title: '老对话',
      titleSource: 'renamed',
      archived: false,
      createdAt: 1,
      updatedAt: 5,
    },
    {
      id: 's-new',
      groupId: 'g-new',
      title: '新对话',
      titleSource: 'renamed',
      archived: false,
      createdAt: 1,
      updatedAt: 2,
    },
  ];
  const opened: WorkspaceData = applyEvent(
    { ...EMPTY_WORKSPACE, activeSessionId: 's-old' },
    groupsState({ activeGroupId: 'g-old', groups: [], sessions }),
  );

  it('切到空群：上一个群点开的对话放掉，中栏是空的', () => {
    const next = applyEvent(
      opened,
      groupsState({ activeGroupId: 'g-empty', sessionId: 'g-empty', groups: [], sessions }),
    );
    expect(next.activeSessionId).toBe('');
    expect(shownSessionId(next)).toBe('');
  });

  it('切到有对话的群：回到那个群最近的一条', () => {
    const next = applyEvent(
      opened,
      groupsState({ activeGroupId: 'g-new', sessionId: 's-new', groups: [], sessions }),
    );
    expect(shownSessionId(next)).toBe('s-new');
  });

  it('界面自己换群时已挑好新群里的对话：留着不动', () => {
    const picked = { ...opened, activeSessionId: 's-new' };
    const next = applyEvent(
      picked,
      groupsState({ activeGroupId: 'g-new', sessionId: 's-new', groups: [], sessions }),
    );
    expect(next.activeSessionId).toBe('s-new');
  });
});
