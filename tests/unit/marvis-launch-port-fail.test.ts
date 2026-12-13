// 覆盖：plugins/member-marvis
import { describe, expect, it, vi } from 'vitest';

interface DriverOptions {
  fetch: typeof fetch;
  WebSocket: typeof WebSocket;
  launcher?: (args: readonly string[]) => Promise<unknown>;
  hasProcess?: () => Promise<boolean>;
  isProcessAlive?: (pid: number) => Promise<boolean>;
  waitMs?: number;
  waitAttempts?: number;
}

interface Driver {
  openWindow(): Promise<{ action: string }>;
  dispose?(): Promise<void>;
}

interface RealDriverModule {
  createMarvisDriver: (options: DriverOptions) => Driver;
}

const driverUrl = new URL('../../plugins/member-marvis/driver.mjs', import.meta.url).href;
const driverPromise = import(driverUrl) as Promise<RealDriverModule>;

class FakeWebSocket {
  close(): void {
    return undefined;
  }
}

/** 端口状态按 fetch 次数决定：改 openAt 就能控制第几次开始通。 */
function makeFetch() {
  let calls = 0;
  let openAt = Number.POSITIVE_INFINITY;
  return {
    fetch: (() => {
      calls += 1;
      return Promise.resolve({ ok: calls >= openAt });
    }) as unknown as typeof fetch,
    calls: () => calls,
    openFrom: (at: number) => {
      openAt = at;
    },
  };
}

const launchFailMessage = 'Marvis 已打开但调试端口没开，可稍后重试或手动关掉';

describe('Marvis 拉起后等不到调试端口：当作还开着，不重复拉起、不强杀', () => {
  it('端口不通：报错说明还开着，并记下拉起的进程号', async () => {
    const { createMarvisDriver } = await driverPromise;
    const net = makeFetch();
    const launch = vi.fn(() => Promise.resolve(4242));
    const isAlive = vi.fn(() => Promise.resolve(true));
    const driver = createMarvisDriver({
      fetch: net.fetch,
      WebSocket: FakeWebSocket as unknown as typeof WebSocket,
      launcher: launch,
      hasProcess: () => Promise.resolve(false),
      isProcessAlive: isAlive,
      waitMs: 0,
      waitAttempts: 2,
    });
    try {
      await expect(driver.openWindow()).rejects.toThrow(launchFailMessage);
      expect(launch).toHaveBeenCalledTimes(1);
      // 下次启动先看记下来的进程还在不在，而不是直接再拉一个。
      net.openFrom(net.calls() + 100);
      await expect(driver.openWindow()).rejects.toThrow(launchFailMessage);
      expect(isAlive).toHaveBeenCalledWith(4242);
      expect(launch).toHaveBeenCalledTimes(1);
    } finally {
      await driver.dispose?.();
    }
  });

  it('第二次启动：记下的进程还在就只等端口，不再拉起第二个', async () => {
    const { createMarvisDriver } = await driverPromise;
    const net = makeFetch();
    const launch = vi.fn(() => Promise.resolve(9100));
    const isAlive = vi.fn(() => Promise.resolve(true));
    const driver = createMarvisDriver({
      fetch: net.fetch,
      WebSocket: FakeWebSocket as unknown as typeof WebSocket,
      launcher: launch,
      hasProcess: () => Promise.resolve(false),
      isProcessAlive: isAlive,
      waitMs: 0,
      waitAttempts: 2,
    });
    try {
      await expect(driver.openWindow()).rejects.toThrow(launchFailMessage);
      // 入口探测仍不通、等端口时才通：走的是「进程还在、只等端口」这条路。
      net.openFrom(net.calls() + 2);
      await expect(driver.openWindow()).resolves.toEqual({ action: 'opened' });
      expect(launch).toHaveBeenCalledTimes(1);
      expect(isAlive).toHaveBeenCalledWith(9100);
    } finally {
      await driver.dispose?.();
    }
  });
});
