import { describe, expect, it } from 'vitest';
import { contextLine } from '../status/UsageCard';
import { applyActivityEvent, formatCost, formatCount, percent, type UsageRow } from './store';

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
    expect(contextLine(undefined, true).title).toBe('没报 token 数');
  });
  it('只报花费时保留花费，只写没报 token，不再说完全不上报用量', async () => {
    applyActivityEvent('usage/updated', {
      memberId: 'cost-only',
      cost: { amount: 1.23 },
      at: 1,
    });
    const state = (await import('./store')).activityState();
    expect(state.noUsage.has('cost-only')).toBe(true);
    expect(contextLine(state.usage['cost-only'], true).title).toBe('没报 token 数');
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
    expect(contextLine(state.usage['no-tokens'], true).title).toBe('没报 token 数');
    expect(formatCost(state.usage['money'])).toBe('花费 2.00（没报币种）');
    expect(state.noUsage.has('guess')).toBe(false);
    expect(contextLine(state.usage['guess'], false).title).toBe('对话容量 约10%（估算）');
  });
  it('估算态显式标估算，size 为 0 不冒充不可用', () => {
    expect(contextLine(row({ estimated: true }), false).title).toBe('对话容量 约22%（估算）');
    expect(percent(row({ used: 0, size: 0 }))).toBeNull();
  });
});
