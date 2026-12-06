import type { Socket } from 'node:net';
import { describe, expect, it } from 'vitest';
import { createConnectionRateLimiter, createRateLimiter } from './rate-limit';

describe('createRateLimiter', () => {
  it('窗口过期后键被删', () => {
    let now = 0;
    const limiter = createRateLimiter({ now: () => now });
    limiter.allow('a');
    limiter.allow('b');
    expect(limiter.has('a')).toBe(true);
    expect(limiter.has('b')).toBe(true);
    now = 1000; // 推进一个窗口，'a'、'b' 都过期
    limiter.allow('c');
    expect(limiter.has('a')).toBe(false);
    expect(limiter.has('b')).toBe(false);
    expect(limiter.has('c')).toBe(true);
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
