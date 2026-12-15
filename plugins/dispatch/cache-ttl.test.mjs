import { describe, expect, it } from 'vitest';
import { cacheExpired, cacheTtlMs } from './cache-ttl.mjs';

const HOUR = 60 * 60 * 1000;

describe('会话缓存时长', () => {
  it('风 12 小时，其余 1 小时', () => {
    expect(cacheTtlMs('feng')).toBe(12 * HOUR);
    expect(cacheTtlMs('claude')).toBe(HOUR);
    expect(cacheTtlMs('gemini')).toBe(HOUR);
  });

  it('静置超过缓存时长才算过期', () => {
    const now = 100 * HOUR;
    expect(cacheExpired('claude', now - 2 * HOUR, now)).toBe(true);
    expect(cacheExpired('claude', now - 30 * 60 * 1000, now)).toBe(false);
    expect(cacheExpired('feng', now - 2 * HOUR, now)).toBe(false);
    expect(cacheExpired('feng', now - 13 * HOUR, now)).toBe(true);
  });

  it('拿不到上次动静的时刻按还新鲜算', () => {
    expect(cacheExpired('claude', undefined, 5 * HOUR)).toBe(false);
    expect(cacheExpired('claude', 0, 5 * HOUR)).toBe(false);
  });
});
