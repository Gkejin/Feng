import { describe, expect, it } from 'vitest';

interface QuotaEvent {
  readonly type: 'quota';
  readonly window: 'five_hour' | 'weekly';
  readonly resetAt: number;
  readonly source: 'auto_status';
  readonly usedPercent?: number;
}

// launch.d.mts 的 QuotaView 还没跟上新增的额度事件字段，测试里按实际返回形状收窄。
const { parseQuota } = (await import('../../plugins/member-codex/launch.mjs')) as unknown as {
  parseQuota: (events: readonly Record<string, unknown>[]) => { quotaEvents: QuotaEvent[] };
};

describe('member-codex rate_limits 额度事件', () => {
  it('primary 300 分钟报出 five_hour 额度事件', () => {
    const quota = parseQuota([
      {
        type: 'turn.completed',
        rate_limits: { primary: { resets_at: 1764938400, window_minutes: 300 } },
      },
    ]);
    expect(quota.quotaEvents).toEqual([
      { type: 'quota', window: 'five_hour', resetAt: 1764938400 * 1000, source: 'auto_status' },
    ]);
  });

  it('secondary 10080 分钟报出 weekly 额度事件', () => {
    const quota = parseQuota([
      {
        type: 'turn.completed',
        rate_limits: { secondary: { resets_at: 1765024800, window_minutes: 10080 } },
      },
    ]);
    expect(quota.quotaEvents).toEqual([
      { type: 'quota', window: 'weekly', resetAt: 1765024800 * 1000, source: 'auto_status' },
    ]);
  });

  it('两档都在时按 primary、secondary 的顺序各报一条', () => {
    const quota = parseQuota([
      {
        rate_limits: {
          primary: { resets_at: 1764938400, window_minutes: 300 },
          secondary: { resets_at: 1765024800, window_minutes: 10080 },
        },
      },
    ]);
    expect(quota.quotaEvents).toEqual([
      { type: 'quota', window: 'five_hour', resetAt: 1764938400 * 1000, source: 'auto_status' },
      { type: 'quota', window: 'weekly', resetAt: 1765024800 * 1000, source: 'auto_status' },
    ]);
  });

  it('未知窗口分钟数忽略，不出额度事件', () => {
    const quota = parseQuota([
      { rate_limits: { primary: { resets_at: 1764938400, window_minutes: 60 } } },
      { rate_limits: { secondary: { resets_at: 1765024800, window_minutes: 1440 } } },
    ]);
    expect(quota.quotaEvents).toEqual([]);
  });

  it('认得出的窗口缺 resets_at 也不出事件', () => {
    const quota = parseQuota([{ rate_limits: { primary: { window_minutes: 300 } } }]);
    expect(quota.quotaEvents).toEqual([]);
  });

  it('rate_limits 带 used_percent 时事件带 usedPercent', () => {
    const quota = parseQuota([
      {
        rate_limits: {
          primary: { resets_at: 1764938400, window_minutes: 300, used_percent: 42.5 },
        },
      },
    ]);
    expect(quota.quotaEvents).toEqual([
      {
        type: 'quota',
        window: 'five_hour',
        resetAt: 1764938400 * 1000,
        source: 'auto_status',
        usedPercent: 42.5,
      },
    ]);
  });

  it('rate_limits 不带 used_percent 时事件没有 usedPercent 字段', () => {
    const quota = parseQuota([
      { rate_limits: { secondary: { resets_at: 1765024800, window_minutes: 10080 } } },
    ]);
    expect(quota.quotaEvents).toEqual([
      { type: 'quota', window: 'weekly', resetAt: 1765024800 * 1000, source: 'auto_status' },
    ]);
    expect(quota.quotaEvents[0]).not.toHaveProperty('usedPercent');
  });
});
