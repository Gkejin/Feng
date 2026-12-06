import type { Socket } from 'node:net';
import { describe, expect, it, vi } from 'vitest';
import { createConnectionRateLimiter, createRateLimiter } from './rate-limit';

describe('createRateLimiter', () => {
  it('窗口过期后键被删', () => {
    let now = 0;
    const limiter = createRateLimiter({ now: () => now });
    const deleted = vi.spyOn(Map.prototype, 'delete');
    try {
      limiter.allow('client');
      expect(deleted).not.toHaveBeenCalled();
      now = 1000; // 窗口过期
      limiter.allow('client');
      expect(deleted).toHaveBeenCalledWith('client');
    } finally {
      deleted.mockRestore();
    }
  });
});

describe('createConnectionRateLimiter', () => {
  it('同一连接 30 次内不拦、第 31 次拦', () => {
    const limiter = createConnectionRateLimiter();
    const socket = {} as Socket;
    const results: boolean[] = [];
    for (let index = 0; index < 31; index += 1) {
      results.push(limiter.allow(socket));
    }
    expect(results.slice(0, 30).every(Boolean)).toBe(true);
    expect(results[30]).toBe(false);
  });
});
