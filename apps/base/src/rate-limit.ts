import type { Socket } from 'node:net';
import { RATE_LIMIT_PER_SECOND } from './request-guard';

export interface RateLimiter {
  allow(key: string): boolean;
  /** 只读：该键当前是否还在表里，供测试观察过期键有没有被删掉。 */
  has(key: string): boolean;
}

export interface ConnectionRateLimiter {
  allow(socket: Socket): boolean;
}

/**
 * 每个 TCP 连接一个固定窗口令牌桶：同一条连接每秒 30 次，第 31 次判否。
 * 用 WeakMap 挂连接上，连接关掉桶就跟着走，不需要额外的清理定时器。
 */
export function createConnectionRateLimiter(
  options: {
    readonly ratePerSecond?: number;
    readonly now?: () => number;
  } = {},
): ConnectionRateLimiter {
  const limit = options.ratePerSecond ?? RATE_LIMIT_PER_SECOND;
  const now = options.now ?? Date.now;
  const buckets = new WeakMap<Socket, { count: number; startedAt: number }>();
  return {
    allow(socket) {
      const at = now();
      const bucket = buckets.get(socket);
      if (bucket === undefined || at - bucket.startedAt >= 1000) {
        buckets.set(socket, { count: 1, startedAt: at });
        return true;
      }
      bucket.count += 1;
      return bucket.count <= limit;
    },
  };
}

/** 固定窗口限流：每秒 30 次，第 31 次回 429；时钟可注入以便测试。 */
export function createRateLimiter(
  options: {
    readonly ratePerSecond?: number;
    readonly now?: () => number;
  } = {},
): RateLimiter {
  const limit = options.ratePerSecond ?? 30;
  const now = options.now ?? Date.now;
  const buckets = new Map<string, { count: number; startedAt: number }>();
  let lastSweepAt = now();
  return {
    allow(key) {
      const at = now();
      // 至多每个窗口扫一遍，把 startedAt 已过期的键全删掉，免得来过一次的键永久留在 Map 里只增不删。
      if (at - lastSweepAt >= 1000) {
        for (const [staleKey, stale] of buckets) {
          if (at - stale.startedAt >= 1000) {
            buckets.delete(staleKey);
          }
        }
        lastSweepAt = at;
      }
      const bucket = buckets.get(key);
      if (bucket === undefined || at - bucket.startedAt >= 1000) {
        buckets.set(key, { count: 1, startedAt: at });
        return true;
      }
      bucket.count += 1;
      return bucket.count <= limit;
    },
    has(key) {
      return buckets.has(key);
    },
  };
}
