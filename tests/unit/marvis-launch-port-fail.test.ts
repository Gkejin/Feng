// 覆盖：plugins/member-marvis
/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-argument */
import { afterEach, describe, expect, it, vi } from 'vitest';

interface WaitNotice {
  message: string;
  totalMs: number;
  attempts: number;
}

interface DriverOptions {
  fetch: typeof fetch;
  WebSocket: typeof WebSocket;
  launcher?: (args: readonly string[]) => Promise<unknown>;
  hasProcess?: () => Promise<boolean>;
  isProcessAlive?: (pid: number) => Promise<boolean>;
  waitMs?: number;
  waitAttempts?: number;
  onPortWait?: (notice: WaitNotice) => void;
}

interface Driver {
  connect(options?: { onWaiting?: (notice: WaitNotice) => void }): Promise<unknown>;
  openWindow(options?: { onWaiting?: (notice: WaitNotice) => void }): Promise<{ action: string }>;
  dispose?(): Promise<void>;
}

interface RealDriverModule {
  createMarvisDriver: (options: DriverOptions) => Driver;
}

const driverUrl = new URL('../../plugins/member-marvis/driver.mjs', import.meta.url).href;
const driverPromise = import(driverUrl) as Promise<RealDriverModule>;

interface ConnectionModule {
  MARVIS_PORT_OCCUPIED_CODE: string;
  MARVIS_PORT_DOWN_CODE: string;
  MARVIS_PORT_OCCUPIED_MESSAGE: string;
  probeMarvisPort: (
    fetchImpl: (url: string) => Promise<unknown>,
  ) => Promise<{ state: string; browser: string }>;
}
const connectionUrl = new URL('../../plugins/member-marvis/connection.mjs', import.meta.url).href;
const connectionPromise = import(connectionUrl) as Promise<ConnectionModule>;
const corePromise = import('../../plugins/member-marvis/index.mjs');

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

/** 假的调试端口：按地址回 /json/version 和 /json/list，可设成不通、被别的程序占着或是 Marvis。 */
function fakePort(mode: 'down' | 'occupied' | 'marvis' | 'marvis-by-list') {
  const urls: string[] = [];
  const impl = (url: string) => {
    urls.push(url);
    if (mode === 'down') return Promise.reject(new Error('ECONNREFUSED'));
    if (url.endsWith('/json/version')) {
      const browser = mode === 'marvis' ? 'Marvis/3.2.0' : 'Chrome/131.0.0.0';
      return Promise.resolve({ ok: true, json: () => Promise.resolve({ Browser: browser }) });
    }
    const list =
      mode === 'marvis-by-list'
        ? [{ type: 'page', url: 'https://marvis.example.com/chat' }]
        : [{ type: 'page', url: 'https://example.com/' }];
    return Promise.resolve({ ok: true, json: () => Promise.resolve(list) });
  };
  return { fetch: impl as unknown as typeof fetch, urls };
}

describe('调试端口被别的程序占着和一直不通分开认', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('探测：Browser 写着别的浏览器、页面里也没有 Marvis，算被占；写着 Marvis 或有 Marvis 页面才算 Marvis', async () => {
    const { probeMarvisPort } = await connectionPromise;
    expect((await probeMarvisPort(fakePort('occupied').fetch as any)).state).toBe('occupied');
    expect((await probeMarvisPort(fakePort('marvis').fetch as any)).state).toBe('marvis');
    expect((await probeMarvisPort(fakePort('marvis-by-list').fetch as any)).state).toBe('marvis');
    expect((await probeMarvisPort(fakePort('down').fetch as any)).state).toBe('down');
    // 应答里读不出 Browser：没法说它不是 Marvis，照旧按通了算。
    const bare = (() => Promise.resolve({ ok: true })) as any;
    expect((await probeMarvisPort(bare)).state).toBe('marvis');
  });

  it('打开窗口时 9222 被别的程序占着：当场报被占，不拉起、不等端口', async () => {
    const { createMarvisDriver } = await driverPromise;
    const { MARVIS_PORT_OCCUPIED_CODE, MARVIS_PORT_OCCUPIED_MESSAGE } = await connectionPromise;
    const port = fakePort('occupied');
    const launch = vi.fn(() => Promise.resolve(4242));
    const onWaiting = vi.fn();
    const driver = createMarvisDriver({
      fetch: port.fetch,
      WebSocket: FakeWebSocket as unknown as typeof WebSocket,
      launcher: launch,
      hasProcess: () => Promise.resolve(false),
      waitMs: 1000,
      waitAttempts: 60,
    });
    try {
      const error = await driver.openWindow({ onWaiting }).catch((caught: unknown) => caught);
      expect(error).toBeInstanceOf(Error);
      expect((error as Error).message).toBe(MARVIS_PORT_OCCUPIED_MESSAGE);
      expect((error as { code?: string }).code).toBe(MARVIS_PORT_OCCUPIED_CODE);
      expect(launch).not.toHaveBeenCalled();
      expect(onWaiting).not.toHaveBeenCalled();
    } finally {
      await driver.dispose?.();
    }
  });

  it('派活连接时 9222 被别的程序占着：报被占，不查进程、不拉起', async () => {
    const { createMarvisDriver } = await driverPromise;
    const { MARVIS_PORT_OCCUPIED_CODE } = await connectionPromise;
    const launch = vi.fn(() => Promise.resolve(1));
    const hasProcess = vi.fn(() => Promise.resolve(true));
    const driver = createMarvisDriver({
      fetch: fakePort('occupied').fetch,
      WebSocket: FakeWebSocket as unknown as typeof WebSocket,
      launcher: launch,
      hasProcess,
      waitMs: 0,
      waitAttempts: 2,
    });
    try {
      await expect(driver.connect()).rejects.toMatchObject({ code: MARVIS_PORT_OCCUPIED_CODE });
      expect(launch).not.toHaveBeenCalled();
      expect(hasProcess).not.toHaveBeenCalled();
    } finally {
      await driver.dispose?.();
    }
  });

  it('拉起后等端口：开始等时发一条中间提示，等满有界的次数就报一直不通', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(Date.now());
    const { createMarvisDriver } = await driverPromise;
    const { MARVIS_PORT_DOWN_CODE } = await connectionPromise;
    const port = fakePort('down');
    const launch = vi.fn(() => Promise.resolve(5150));
    const notices: WaitNotice[] = [];
    const driver = createMarvisDriver({
      fetch: port.fetch,
      WebSocket: FakeWebSocket as unknown as typeof WebSocket,
      launcher: launch,
      hasProcess: () => Promise.resolve(false),
      isProcessAlive: () => Promise.resolve(true),
      waitMs: 1000,
      waitAttempts: 5,
    });
    try {
      const pending = driver
        .openWindow({ onWaiting: (notice) => notices.push(notice) })
        .catch((caught: unknown) => caught);
      await vi.advanceTimersByTimeAsync(5 * 1000);
      const error = await pending;
      expect((error as { code?: string }).code).toBe(MARVIS_PORT_DOWN_CODE);
      expect((error as Error).message).toBe(launchFailMessage);
      expect(launch).toHaveBeenCalledTimes(1);
      // 只发一条提示，写明在等调试端口、最多等多久。
      expect(notices).toHaveLength(1);
      expect(notices[0]?.message).toContain('正在等 Marvis 调试端口');
      expect(notices[0]?.message).toContain('5 秒');
      expect(notices[0]?.totalMs).toBe(5000);
      // 入口探一次，加上有界的 5 次：不多等。
      expect(port.urls.filter((url) => url.endsWith('/json/version'))).toHaveLength(6);
    } finally {
      await driver.dispose?.();
    }
  });

  it('没传 onWaiting 时用驱动级的 onPortWait 发提示', async () => {
    const { createMarvisDriver } = await driverPromise;
    const onPortWait = vi.fn();
    const driver = createMarvisDriver({
      fetch: fakePort('down').fetch,
      WebSocket: FakeWebSocket as unknown as typeof WebSocket,
      launcher: () => Promise.resolve(77),
      hasProcess: () => Promise.resolve(false),
      waitMs: 0,
      waitAttempts: 3,
      onPortWait,
    });
    try {
      await expect(driver.connect()).rejects.toThrow('调试端口 9222 一直没有通');
      expect(onPortWait).toHaveBeenCalledTimes(1);
    } finally {
      await driver.dispose?.();
    }
  });
});

describe('起不来时按原因分开提示', () => {
  function failingDriver(error: Error, waitingMessage = '') {
    const fail = () => Promise.reject(new Error('不该走到这里'));
    return {
      connect: (options?: { onWaiting?: (notice: WaitNotice) => void }) => {
        if (waitingMessage !== '') {
          options?.onWaiting?.({ message: waitingMessage, totalMs: 60_000, attempts: 60 });
        }
        return Promise.reject(error);
      },
      createConversation: fail,
      listConversations: () => Promise.resolve([]),
      getReply: fail,
      stop: () => Promise.resolve({ stopped: true }),
      listPendingCards: () => Promise.resolve([]),
      clickCard: fail,
      openWindow: () => Promise.reject(error),
      dispose: () => Promise.resolve(),
    };
  }

  async function runStart(error: Error, waitingMessage = '') {
    const core = await corePromise;
    const events: { event: string; payload: any }[] = [];
    const service = (core.createMarvisService as any)({
      driver: failingDriver(error, waitingMessage),
      settings: { values: { 'concurrency.marvis': 1 } },
      emit(event: string, payload: any) {
        events.push({ event, payload });
      },
      pollMs: 0,
      pollAttempts: 1,
    });
    try {
      await expect(
        service.handleAcpCommand({
          op: 'start',
          memberId: 'marvis',
          sessionId: 's1',
          taskId: 't1',
        }),
      ).rejects.toThrow(error.message);
      return events;
    } finally {
      await service.dispose();
    }
  }

  it('被别的程序占着：叫人先关掉占着 9222 的程序，不叫人退出 Marvis', async () => {
    const { MARVIS_PORT_OCCUPIED_CODE, MARVIS_PORT_OCCUPIED_MESSAGE } = await connectionPromise;
    const error = Object.assign(new Error(MARVIS_PORT_OCCUPIED_MESSAGE), {
      code: MARVIS_PORT_OCCUPIED_CODE,
    });
    const events = await runStart(error);
    const attention = events.find((item) => item.event === 'member/attention');
    expect(String(attention?.payload.body)).toContain('被别的程序占着');
    expect(String(attention?.payload.body)).toContain('先关掉占着它的程序');
    expect(String(attention?.payload.body)).not.toContain('先彻底退出 Marvis');
    const notice = events.find(
      (item) => item.event === 'dispatch/notice' && item.payload.kind === 'marvis_problem',
    );
    expect(String(notice?.payload.message)).toContain('先关掉占着它的程序');
  });

  it('一直不通（带原因码）：照旧叫人先彻底退出 Marvis 再用风打开', async () => {
    const { MARVIS_PORT_DOWN_CODE } = await connectionPromise;
    const error = Object.assign(new Error('Marvis 已拉起，但调试端口 9222 一直没有通'), {
      code: MARVIS_PORT_DOWN_CODE,
    });
    const events = await runStart(error, '正在等 Marvis 调试端口 9222 打开（最多等 60 秒）');
    const attention = events.find((item) => item.event === 'member/attention');
    expect(String(attention?.payload.body)).toContain('先彻底退出 Marvis');
    expect(String(attention?.payload.body)).not.toContain('先关掉占着它的程序');
    // 等端口那条中间提示原样发成一条中性的通知。
    const waiting = events.find(
      (item) =>
        item.event === 'dispatch/notice' &&
        String(item.payload.message).startsWith('正在等 Marvis 调试端口'),
    );
    expect(waiting?.payload.kind).toBe('marvis_opened');
  });

  it('点「用风打开 Marvis」碰上被占：通知里写被占和先关掉占着的程序', async () => {
    const core = await corePromise;
    const { MARVIS_PORT_OCCUPIED_CODE, MARVIS_PORT_OCCUPIED_MESSAGE } = await connectionPromise;
    const error = Object.assign(new Error(MARVIS_PORT_OCCUPIED_MESSAGE), {
      code: MARVIS_PORT_OCCUPIED_CODE,
    });
    const service = (core.createMarvisService as any)({
      driver: failingDriver(error),
      settings: { values: {} },
      emit: () => undefined,
    });
    try {
      const result = await service.openMarvis();
      expect(result.kind).toBe('marvis_problem');
      expect(result.message).toContain('被别的程序占着');
      expect(result.message).toContain('先关掉占着它的程序');
    } finally {
      await service.dispose();
    }
  });
});
