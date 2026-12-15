import { describe, expect, it } from 'vitest';
import { contextLine } from '../status/UsageCard';
import {
  activityState,
  applyActivityEvent,
  formatCost,
  formatCount,
  markRead,
  percent,
  pointsToLive,
  type UsageRow,
} from './store';

function row(over: Partial<UsageRow> = {}): UsageRow {
  return {
    used: 45000,
    size: 200000,
    cost: 0.12,
    currency: 'CNY',
    estimated: false,
    at: 1,
    reported: true,
    ...over,
  };
}

describe('S25 用量三态与金额', () => {
  it('真报的数算百分比，金额只在成员真报时出现', () => {
    expect(percent(row())).toBe(22);
    expect(formatCount(200000)).toBe('20 万');
    expect(formatCost(row())).toBe('花费 ¥0.12');
    expect(formatCost(row({ currency: '' }))).toBe('花费 0.12（没报币种）');
    expect(contextLine(row(), false).title).toBe('对话容量 22%');
  });
  it('没有上报不拿 0% 冒充不可用', () => {
    expect(percent(undefined)).toBeNull();
    expect(formatCost(row({ cost: null }))).toBe('');
    expect(contextLine(undefined, false).title).toBe('这个成员还没报过对话容量');
  });
  it('成员明确不上报 token 时说人话，不把未报写成 0', () => {
    expect(contextLine(undefined, true).title).toBe('没报对话容量');
  });
  it('只报花费时保留花费，只写没报 token，不再说完全不上报用量', async () => {
    applyActivityEvent('usage/updated', {
      memberId: 'cost-only',
      cost: { amount: 1.23 },
      at: 1,
    });
    const state = (await import('./store')).activityState();
    expect(state.noUsage.has('cost-only')).toBe(true);
    expect(contextLine(state.usage['cost-only'], true).title).toBe('没报对话容量');
    expect(formatCost(state.usage['cost-only'])).toBe('花费 1.23（没报币种）');
  });
  it('线上走群状态：没报 token、只报钱、估算三种跟测试事件落成一样', async () => {
    applyActivityEvent('groups/state', {
      state: {
        usage: {
          byMember: {
            'no-tokens': { used: null, size: null, cost: null, tokenReported: false },
            money: { used: null, size: null, cost: 2, currency: '', tokenReported: false },
            guess: { used: 100, size: 1000, cost: null, estimated: true, tokenReported: true },
          },
        },
      },
    });
    const state = (await import('./store')).activityState();
    expect(state.noUsage.has('no-tokens')).toBe(true);
    expect(contextLine(state.usage['no-tokens'], true).title).toBe('没报对话容量');
    expect(formatCost(state.usage['money'])).toBe('花费 2.00（没报币种）');
    expect(state.noUsage.has('guess')).toBe(false);
    expect(contextLine(state.usage['guess'], false).title).toBe('对话容量 10%（估算）');
  });
  it('估算态显式标估算，size 为 0 不冒充不可用', () => {
    expect(contextLine(row({ estimated: true }), false).title).toBe('对话容量 22%（估算）');
    expect(percent(row({ used: 0, size: 0 }))).toBeNull();
  });
});

describe('删了小组、对话后，指向它们的通知不留', () => {
  const groups = new Set(['g1']);
  const sessions = new Set(['s1']);
  it('小组或对话不在了就不算', () => {
    expect(pointsToLive({ groupId: 'g1', sessionId: 's1' }, groups, sessions)).toBe(true);
    expect(pointsToLive({ groupId: 'g2', sessionId: 's1' }, groups, sessions)).toBe(false);
    expect(pointsToLive({ groupId: 'g1', sessionId: 's9' }, groups, sessions)).toBe(false);
    expect(pointsToLive({ groupId: '', sessionId: 'idle' }, groups, sessions)).toBe(true);
  });

  it('整状态推来时，删掉的小组和删进最近删除的对话那几条从通知里去掉', () => {
    const inbox = [
      { id: 'n-keep', groupId: 'g1', sessionId: 's1', kind: 'new_reply', at: 1 },
      { id: 'n-group', groupId: 'g-gone', sessionId: 's-gone', kind: 'new_reply', at: 2 },
      { id: 'n-trash', groupId: 'g1', sessionId: 's-trash', kind: 'new_reply', at: 3 },
    ];
    applyActivityEvent('groups/state', {
      state: {
        groups: [
          { id: 'g1', name: '留着' },
          { id: 'g-gone', name: '要删' },
        ],
        sessions: [{ id: 's1' }, { id: 's-gone' }, { id: 's-trash' }],
        inbox,
      },
    });
    expect(activityState().items.map((item) => item.id)).toEqual(
      expect.arrayContaining(['n-keep', 'n-group', 'n-trash']),
    );
    applyActivityEvent('groups/state', {
      state: {
        groups: [{ id: 'g1', name: '留着' }],
        sessions: [{ id: 's1' }, { id: 's-trash', deletedAt: 5 }],
        inbox: [inbox[0], inbox[2]],
      },
    });
    const ids = activityState().items.map((item) => item.id);
    expect(ids).toContain('n-keep');
    expect(ids).not.toContain('n-group');
    expect(ids).not.toContain('n-trash');
  });

  it('删进最近删除的先收起来，撤销后带着已读回来；彻底删了才丢（复审第四节）', () => {
    const groups = [{ id: 'g1', name: '留着' }];
    const note = { id: 'n-back', groupId: 'g1', sessionId: 's-back', kind: 'new_reply', at: 9 };
    applyActivityEvent('groups/state', {
      state: { groups, sessions: [{ id: 's1' }, { id: 's-back' }], inbox: [note] },
    });
    markRead(['n-back']);
    applyActivityEvent('groups/state', {
      state: { groups, sessions: [{ id: 's1' }, { id: 's-back', deletedAt: 5 }], inbox: [note] },
    });
    expect(activityState().items.map((item) => item.id)).not.toContain('n-back');
    expect(activityState().parked.map((item) => item.id)).toContain('n-back');
    // 撤销删除：服务端照样推这条，回来时还是已读，不按未读再冒出来。
    applyActivityEvent('groups/state', {
      state: { groups, sessions: [{ id: 's1' }, { id: 's-back' }], inbox: [note] },
    });
    const back = activityState().items.find((item) => item.id === 'n-back');
    expect(back?.read).toBe(true);
    expect(activityState().parked).toHaveLength(0);
    // 服务端已经不带这条了也照样回来。
    applyActivityEvent('groups/state', {
      state: { groups, sessions: [{ id: 's1' }, { id: 's-back', deletedAt: 6 }], inbox: [] },
    });
    applyActivityEvent('groups/state', {
      state: { groups, sessions: [{ id: 's1' }, { id: 's-back' }], inbox: [] },
    });
    expect(activityState().items.map((item) => item.id)).toContain('n-back');
    // 彻底删掉对话：暂存里也丢。
    applyActivityEvent('groups/state', {
      state: { groups, sessions: [{ id: 's1' }, { id: 's-back', deletedAt: 7 }], inbox: [] },
    });
    applyActivityEvent('groups/state', { state: { groups, sessions: [{ id: 's1' }], inbox: [] } });
    expect(activityState().items.map((item) => item.id)).not.toContain('n-back');
    expect(activityState().parked).toHaveLength(0);
  });
});
