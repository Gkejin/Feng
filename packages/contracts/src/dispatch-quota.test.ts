import { describe, expect, it } from 'vitest';
import {
  dispatchQuotaStamp,
  parseDispatchQuota,
  parseLocalMinute,
  restStatusAt,
} from './dispatch-quota';

const at = (day: number, hour: number, minute: number): number =>
  new Date(2026, 10, day, hour, minute).getTime();

describe('成员名额：休息时段和指纹', () => {
  it('本机时间认空格和 T 两种写法；写错、日子不存在给 null', () => {
    expect(parseLocalMinute('2026-11-30 09:05')).toBe(at(30, 9, 5));
    expect(parseLocalMinute('2026-11-30T09:05')).toBe(at(30, 9, 5));
    expect(parseLocalMinute('09:05')).toBeNull();
    expect(parseLocalMinute('2026-02-30 09:05')).toBeNull();
    expect(parseLocalMinute('2026-11-30 24:00')).toBeNull();
  });

  it('还没到首次不休；过了首次落在每一轮的前几分钟里就在休，休到哪一刻、下一轮几点都算得出', () => {
    const rule = { first: '2026-11-30 12:00', everyMinutes: 120, restMinutes: 30 };
    expect(restStatusAt(rule, at(30, 11, 0))).toEqual({
      resting: false,
      until: null,
      nextStart: at(30, 12, 0),
    });
    expect(restStatusAt(rule, at(30, 12, 0))).toEqual({
      resting: true,
      until: at(30, 12, 30),
      nextStart: at(30, 14, 0),
    });
    expect(restStatusAt(rule, at(30, 12, 30))).toEqual({
      resting: false,
      until: null,
      nextStart: at(30, 14, 0),
    });
    expect(restStatusAt(rule, at(30, 14, 29))).toMatchObject({
      resting: true,
      until: at(30, 14, 30),
    });
  });

  it('休息不短于间隔、分钟不是正整数、首次写错的规则当没设休息', () => {
    expect(
      restStatusAt({ first: '2026-11-30 12:00', everyMinutes: 30, restMinutes: 30 }, 0),
    ).toBeNull();
    expect(
      restStatusAt({ first: '2026-11-30 12:00', everyMinutes: 60, restMinutes: 0 }, 0),
    ).toBeNull();
    expect(restStatusAt({ first: '12:00', everyMinutes: 60, restMinutes: 10 }, 0)).toBeNull();
  });

  it('收到的名额：坏的那一项按没写处理，不连累别的成员；指纹和键的先后无关', () => {
    const parsed = parseDispatchQuota({
      members: {
        feng: { limit: 6, rest: null },
        marvis: {
          limit: 0,
          rest: { first: '2026-11-30 12:00', everyMinutes: 10, restMinutes: 20 },
        },
        '': { limit: 1 },
      },
      duty: { marvis: false, feng: true, bad: 'yes' },
    });
    expect(parsed?.members).toEqual({
      feng: { limit: 6, rest: null },
      marvis: { limit: null, rest: null },
    });
    expect(parsed?.duty).toEqual({ marvis: false, feng: true });
    expect(parsed?.stamp).toBe(
      dispatchQuotaStamp(
        { marvis: { limit: null, rest: null }, feng: { limit: 6, rest: null } },
        { feng: true, marvis: false },
      ),
    );
    expect(parseDispatchQuota(null)).toBeNull();
    expect(parseDispatchQuota({ duty: {} })).toBeNull();
  });

  it('上限、休息、在岗任何一样变了，指纹就变', () => {
    const base = dispatchQuotaStamp({ feng: { limit: 2, rest: null } }, {});
    expect(dispatchQuotaStamp({ feng: { limit: 3, rest: null } }, {})).not.toBe(base);
    expect(
      dispatchQuotaStamp(
        {
          feng: { limit: 2, rest: { first: '2026-11-30 12:00', everyMinutes: 60, restMinutes: 5 } },
        },
        {},
      ),
    ).not.toBe(base);
    expect(dispatchQuotaStamp({ feng: { limit: 2, rest: null } }, { feng: false })).not.toBe(base);
  });
});
