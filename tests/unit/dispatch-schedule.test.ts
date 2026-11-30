import { describe, expect, it } from 'vitest';

import { nextRuns, missedRuns } from '../../plugins/dispatch/schedule.mjs';

const timezone = 'Asia/Shanghai';
const from = new Date('2026-11-19T00:00:00.000Z');

describe('dispatch/schedule nextRuns', () => {
  it('每天 9 点：从固定时刻起算 3 次（上海 09:00 = UTC 01:00）', () => {
    expect(nextRuns('0 9 * * *', { timezone, from, count: 3 })).toEqual([
      '2026-11-19T01:00:00.000Z',
      '2026-11-20T01:00:00.000Z',
      '2026-11-21T01:00:00.000Z',
    ]);
  });

  it('每周一 9 点：从周四起算 3 个周一', () => {
    expect(nextRuns('0 9 * * 1', { timezone, from, count: 3 })).toEqual([
      '2026-11-23T01:00:00.000Z',
      '2026-11-30T01:00:00.000Z',
      '2026-12-07T01:00:00.000Z',
    ]);
  });

  it('每 15 分钟：从整点起算 3 次', () => {
    expect(nextRuns('*/15 * * * *', { timezone, from, count: 3 })).toEqual([
      '2026-11-19T00:15:00.000Z',
      '2026-11-19T00:30:00.000Z',
      '2026-11-19T00:45:00.000Z',
    ]);
  });

  it('字段数不足的表达式抛中文错误，错误里指出字段数不对', () => {
    expect(() => nextRuns('0 9 *', { timezone, from, count: 3 })).toThrowError(
      /cron 表达式.*不合法/,
    );
    expect(() => nextRuns('0 9 *', { timezone, from, count: 3 })).toThrowError(
      /five, six, or seven/,
    );
  });

  it('不认识的时区抛中文错误，写清要填 IANA 时区名', () => {
    expect(() =>
      nextRuns('0 9 * * *', { timezone: 'Mars/Olympus', from: new Date(), count: 1 }),
    ).toThrowError(/时区「Mars\/Olympus」不认识.*IANA/);
  });

  it('字段值越界的表达式抛中文错误，错误里指出分钟字段', () => {
    expect(() => nextRuns('99 9 * * *', { timezone, from, count: 3 })).toThrowError(/分字段不合法/);
  });
});

describe('dispatch/schedule missedRuns', () => {
  const pattern = '0 9 * * *';
  const lastRun = new Date('2026-11-19T01:00:00.000Z'); // 上海 11-19 09:00
  const now = new Date('2026-11-22T05:00:00.000Z'); // 上海 11-22 13:00，中间错过 3 次

  it('错过三次时 skip 返回空数组', () => {
    expect(missedRuns(pattern, { timezone, lastRun, now, policy: 'skip' })).toEqual([]);
  });

  it('错过三次时 latest 只返回最晚那一次', () => {
    expect(missedRuns(pattern, { timezone, lastRun, now, policy: 'latest' })).toEqual([
      '2026-11-22T01:00:00.000Z',
    ]);
  });

  it('lastRun 之后没有错过的时间点时返回空数组', () => {
    expect(
      missedRuns(pattern, {
        timezone,
        lastRun: new Date('2026-11-22T01:00:00.000Z'),
        now,
        policy: 'latest',
      }),
    ).toEqual([]);
  });

  it('policy 不是 skip 或 latest 时抛中文错误，写清只认这两个值', () => {
    expect(() =>
      missedRuns(pattern, { timezone, lastRun, now, policy: 'earliest' as never }),
    ).toThrowError(/policy 只认 'skip'.*和 'latest'.*两个值/);
  });
});
