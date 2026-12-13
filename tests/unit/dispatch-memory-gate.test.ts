import { describe, expect, it } from 'vitest';
import { freeSlotsOf, memorySlots } from '../../plugins/dispatch/center-wiring.mjs';

const GB = (n: number): number => n * 1024 ** 3;
const MEMORY_LOG_WINDOW_MS = 10 * 60 * 1000;

describe('派活的内存闸门', () => {
  it('按可用内存算能起几个会话：留 1.5GB 给系统、每个 0.6GB，不小于 0', () => {
    expect(memorySlots(GB(0.5))).toBe(0);
    expect(memorySlots(GB(1.5))).toBe(0);
    expect(memorySlots(GB(2.2))).toBe(1);
    expect(memorySlots(GB(8))).toBe(10);
    expect(memorySlots(0)).toBe(0);
    expect(memorySlots(Number.NaN)).toBe(0);
  });

  it('内存不够时空位按内存闸门收，内存够时按名额上限', () => {
    const base = {
      runningCountsByMember: () => ({}),
      limitOf: () => 3,
      freemem: () => GB(2.2),
      log: () => undefined,
      now: () => 0,
    };
    // 2.2GB 只够起 1 个，名额 3 让位给内存。
    expect(freeSlotsOf('feng', base)).toBe(1);
    // 8GB 能起 10 个，名额只有 3，按名额上限。
    expect(freeSlotsOf('feng', { ...base, freemem: () => GB(8) })).toBe(3);
    // 0.5GB 一个都不起。
    expect(freeSlotsOf('feng', { ...base, freemem: () => GB(0.5) })).toBe(0);
  });

  it('内存不够时把原因经 log 记一行，同一句 10 分钟内不重复', () => {
    const logs: string[] = [];
    let at = 1_700_000_000_000;
    const deps = {
      runningCountsByMember: () => ({}),
      limitOf: () => 3,
      freemem: () => GB(0.5),
      log: (message: string) => logs.push(message),
      now: () => at,
    };
    freeSlotsOf('feng', deps);
    expect(logs).toEqual(['内存只剩 0.5 GB，这一轮最多起 0 个']);
    // 同一句 10 分钟内再来不重复记。
    at += MEMORY_LOG_WINDOW_MS - 1;
    freeSlotsOf('feng', deps);
    expect(logs).toHaveLength(1);
    // 过满 10 分钟再记一行。
    at += 2;
    freeSlotsOf('feng', deps);
    expect(logs).toHaveLength(2);
  });
});
