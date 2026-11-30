import { describe, expect, it } from 'vitest';
import {
  createRequestBudget,
  DEFAULT_REQUEST_BUDGET,
  readRequestBudget,
  STOP_GRACE,
} from './request-budget.ts';

describe('请求上限', () => {
  it('默认第 40 次提醒收尾、第 80 次要求停手，再给 3 次写报告后强行结束', () => {
    const guard = createRequestBudget();
    const kinds: string[] = [];
    for (let i = 1; i <= 80 + STOP_GRACE; i++) kinds.push(guard.record().kind);
    expect(kinds[39]).toBe('wrap-up');
    expect(kinds[79]).toBe('stop');
    expect(kinds.at(-1)).toBe('end');
    expect(kinds.filter((kind) => kind !== 'none')).toEqual(['wrap-up', 'stop', 'end']);
    expect(guard.used).toBe(80 + STOP_GRACE);
  });

  it('提醒和停下的话里带上用了几次和上限', () => {
    const guard = createRequestBudget({ 收尾提醒: 1, 停下: 2 });
    const first = guard.record();
    const second = guard.record();
    expect(first.kind === 'wrap-up' && first.text).toContain('已用 1 次请求，上限是 2 次');
    expect(second.kind === 'stop' && second.text).toContain('不要再调用工具');
  });

  it('设置缺项、不是正整数或提醒不早于停下时整项按默认', () => {
    expect(readRequestBudget(undefined)).toEqual(DEFAULT_REQUEST_BUDGET);
    expect(readRequestBudget({ 收尾提醒: 40 })).toEqual(DEFAULT_REQUEST_BUDGET);
    expect(readRequestBudget({ 收尾提醒: 0, 停下: 80 })).toEqual(DEFAULT_REQUEST_BUDGET);
    expect(readRequestBudget({ 收尾提醒: 80, 停下: 40 })).toEqual(DEFAULT_REQUEST_BUDGET);
    expect(readRequestBudget({ 收尾提醒: 20, 停下: 50 })).toEqual({ 收尾提醒: 20, 停下: 50 });
  });
});
