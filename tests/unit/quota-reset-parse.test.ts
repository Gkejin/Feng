import { describe, expect, it } from 'vitest';
import { parseQuotaReset } from '../../packages/contracts/src/error-guidance.js';

const at = Date.parse('2026-12-05T02:00:00Z');

describe('parseQuotaReset', () => {
  it('认 Claude 的人话写法：5 小时额度 + 带时区钟点', () => {
    expect(parseQuotaReset("You've hit your 5-hour limit · resets 9pm (Asia/Manila)", at)).toEqual({
      window: 'five_hour',
      resetAt: Date.parse('2026-12-05T13:00:00Z'),
    });
  });

  it('认 Claude 的结构字段：resetsAt（秒）+ rateLimitType', () => {
    expect(
      parseQuotaReset(
        '{"apiErrorParams":{"rate_limit_info":{"resetsAt":1764938400,"rateLimitType":"five_hour"}}}',
        at,
      ),
    ).toEqual({ window: 'five_hour', resetAt: 1764938400 * 1000 });
    expect(
      parseQuotaReset(
        '{"rate_limit_info":{"resetsAt":1764938400,"rateLimitType":"seven_day"}}',
        at,
      ),
    ).toEqual({ window: 'weekly', resetAt: 1764938400 * 1000 });
  });

  it('认 Antigravity 的相对时长写法「Resets in 3h28m48s.」', () => {
    const text = 'RESOURCE_EXHAUSTED (code 429): Third-party quota reached. Resets in 3h28m48s.';
    expect(parseQuotaReset(text, at)).toEqual({
      window: undefined,
      resetAt: at + (3 * 3600 + 28 * 60 + 48) * 1000,
    });
  });

  it('认 Codex 的 resets_at（秒）+ window_minutes 写法', () => {
    expect(
      parseQuotaReset(
        '{"rate_limits":{"primary":{"resets_at":1764938400,"window_minutes":300}}}',
        at,
      ),
    ).toEqual({ window: 'five_hour', resetAt: 1764938400 * 1000 });
    expect(
      parseQuotaReset('{"secondary":{"resets_at":1765024800,"window_minutes":10080}}', at),
    ).toEqual({ window: 'weekly', resetAt: 1765024800 * 1000 });
  });

  it('带时区的钟点跨零点取最近的未来时刻', () => {
    const late = Date.parse('2026-12-05T15:30:00Z'); // 马尼拉当地 12-05 23:30
    expect(
      parseQuotaReset("You've hit your 5-hour limit · resets 1am (Asia/Manila)", late),
    ).toEqual({
      window: 'five_hour',
      resetAt: Date.parse('2026-12-05T17:00:00Z'), // 马尼拉当地 12-06 01:00
    });
  });

  it('认不出返回 null，Gemini CLI 的写法也不认', () => {
    expect(parseQuotaReset('something went wrong', at)).toBeNull();
    expect(parseQuotaReset('Your quota will reset after 0s.', at)).toBeNull();
    expect(
      parseQuotaReset('Usage limit reached. Access resets at 2026-12-06T03:00:00Z.', at),
    ).toBeNull();
  });
});
