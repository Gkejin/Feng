import { describe, expect, it } from 'vitest';
import {
  dispatchQuotaStamp,
  isValidQuotaWindow,
  parseDispatchQuota,
  type QuotaWindow,
} from '../../packages/contracts/src/index';

const at = (day: number, hour: number, minute: number): number =>
  new Date(2026, 10, day, hour, minute).getTime();

const fiveHour: QuotaWindow = {
  resetAt: at(30, 14, 30),
  source: 'auto_error',
  observedAt: at(30, 9, 30),
  account: 'me@example.com',
};

const weekly: QuotaWindow = {
  resetAt: at(7, 0, 0),
  source: 'auto_status',
  observedAt: at(30, 9, 31),
};

describe('成员名额的两档额度', () => {
  it('两档都带：5 小时和周各记自己的重置时刻、来源、账号', () => {
    const parsed = parseDispatchQuota({
      members: { feng: { limit: 2, rest: null, windows: { five_hour: fiveHour, weekly } } },
    });
    expect(parsed?.members['feng']?.windows).toEqual({ five_hour: fiveHour, weekly });
    expect(parsed?.members['feng']?.windows?.five_hour?.account).toBe('me@example.com');
    expect(parsed?.members['feng']?.windows?.weekly?.account).toBeUndefined();
  });

  it('只带一档：另一档当还不知道', () => {
    const parsed = parseDispatchQuota({
      members: { feng: { limit: 2, rest: null, windows: { weekly } } },
    });
    expect(parsed?.members['feng']?.windows).toEqual({ weekly });
    expect(parsed?.members['feng']?.windows?.five_hour).toBeUndefined();
  });

  it('老数据没有 windows：照常读，上限和休息不变，也不硬塞 windows', () => {
    const parsed = parseDispatchQuota({
      members: {
        feng: { limit: 3, rest: { first: '2026-11-30 12:00', everyMinutes: 120, restMinutes: 30 } },
      },
      duty: { feng: true },
    });
    expect(parsed?.members['feng']?.limit).toBe(3);
    expect(parsed?.members['feng']?.rest?.everyMinutes).toBe(120);
    expect(parsed?.members['feng']?.windows).toBeUndefined();
    expect('windows' in (parsed?.members['feng'] ?? {})).toBe(false);
    if (parsed === null) throw new Error('老数据没解出名额');
    expect(parsed.stamp).toBe(dispatchQuotaStamp(parsed.members, parsed.duty));
  });

  it('写坏的那一档丢掉，好的那一档留着', () => {
    const parsed = parseDispatchQuota({
      members: {
        feng: {
          limit: 2,
          windows: {
            // 来源不认得
            five_hour: { resetAt: at(30, 14, 30), source: 'gossip', observedAt: at(30, 9, 30) },
            weekly,
          },
        },
      },
    });
    expect(parsed?.members['feng']?.windows).toEqual({ weekly });
  });

  it('重置时刻不是能用的毫秒数就丢掉；账号是空串按没写', () => {
    const parsed = parseDispatchQuota({
      members: {
        a: { windows: { five_hour: { resetAt: 'x', source: 'manual', observedAt: at(30, 9, 0) } } },
        b: {
          windows: {
            weekly: {
              resetAt: at(7, 0, 0),
              source: 'manual',
              observedAt: at(30, 9, 0),
              account: '  ',
            },
          },
        },
      },
    });
    expect(parsed?.members['a']?.windows).toBeUndefined();
    expect(parsed?.members['b']?.windows?.weekly).toEqual({
      resetAt: at(7, 0, 0),
      source: 'manual',
      observedAt: at(30, 9, 0),
    });
  });

  it('windows 写成一团乱或者两档都坏：当这一项没写，不连累上限', () => {
    const parsed = parseDispatchQuota({
      members: {
        a: { limit: 2, windows: '两档' },
        b: { limit: 2, windows: { five_hour: null, weekly: 7 } },
      },
    });
    expect(parsed?.members['a']).toEqual({ limit: 2, rest: null });
    expect(parsed?.members['b']).toEqual({ limit: 2, rest: null });
  });

  it('一档额度本身校验得出来', () => {
    expect(isValidQuotaWindow(fiveHour)).toBe(true);
    expect(isValidQuotaWindow({ ...fiveHour, account: '' })).toBe(false);
    expect(isValidQuotaWindow({ ...fiveHour, observedAt: Number.NaN })).toBe(false);
    expect(isValidQuotaWindow({ ...fiveHour, resetAt: Number.POSITIVE_INFINITY })).toBe(false);
  });

  it('指纹：两档额度变了指纹跟着变，写成一模一样指纹就一样', () => {
    const base = dispatchQuotaStamp({ feng: { limit: 2, rest: null } }, {});
    const withWindows = dispatchQuotaStamp(
      { feng: { limit: 2, rest: null, windows: { five_hour: fiveHour, weekly } } },
      {},
    );
    expect(withWindows).not.toBe(base);
    expect(
      dispatchQuotaStamp(
        { feng: { limit: 2, rest: null, windows: { weekly, five_hour: fiveHour } } },
        {},
      ),
    ).toBe(withWindows);
    expect(
      dispatchQuotaStamp(
        {
          feng: {
            limit: 2,
            rest: null,
            windows: { five_hour: { ...fiveHour, resetAt: at(30, 16, 0) }, weekly },
          },
        },
        {},
      ),
    ).not.toBe(withWindows);
  });
});
