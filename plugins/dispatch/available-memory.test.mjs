import { beforeEach, describe, expect, it } from 'vitest';
import { availableMemoryBytes, clearAvailableMemoryCache } from './available-memory.mjs';

beforeEach(() => clearAvailableMemoryCache());

describe('系统真实可用内存读数', () => {
  it('Windows 按 GlobalMemoryStatusEx 的 ullAvailPhys 读，比真空闲页高也照实返回', () => {
    const bytes = availableMemoryBytes({
      platform: 'win32',
      runPowerShell: () => '7516192768\n',
      fallback: () => 1932735283,
    });
    expect(bytes).toBe(7516192768);
  });

  it('Linux 按 /proc/meminfo 的 MemAvailable 读', () => {
    const bytes = availableMemoryBytes({
      platform: 'linux',
      readFile: () => 'MemTotal: 16000000 kB\nMemFree: 1000000 kB\nMemAvailable: 7000000 kB\n',
      fallback: () => 1,
    });
    expect(bytes).toBe(7000000 * 1024);
  });

  it('读不到时退回 os.freemem，0 不当成有效读数', () => {
    expect(
      availableMemoryBytes({ platform: 'win32', runPowerShell: () => '', fallback: () => 123456 }),
    ).toBe(123456);
    clearAvailableMemoryCache();
    expect(availableMemoryBytes({ platform: 'linux', readFile: () => '', fallback: () => 0 })).toBe(
      0,
    );
  });

  it('30 秒内复用上一次读数，过了再读', () => {
    let calls = 0;
    let now = 1000;
    const read = () =>
      availableMemoryBytes({
        platform: 'win32',
        runPowerShell: () => {
          calls += 1;
          return String(1000 + calls);
        },
        fallback: () => 0,
        now: () => now,
      });
    expect(read()).toBe(1001);
    now = 20_000;
    expect(read()).toBe(1001);
    now = 40_000;
    expect(read()).toBe(1002);
  });
});
