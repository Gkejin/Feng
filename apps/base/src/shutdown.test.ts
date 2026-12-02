import type { Server } from 'node:http';
import { describe, expect, it, vi } from 'vitest';
import { createShutdownHandler, SHUTDOWN_SETTLE_TIMEOUT_MS } from './shutdown';

describe('优雅关闭', () => {
  it('先关服务再退出', async () => {
    const calls: string[] = [];
    const close = vi.fn((callback: (error?: Error) => void) => {
      calls.push('close');
      callback();
    });
    const server = { close } as unknown as Server;
    const exit = vi.fn(() => {
      calls.push('exit');
    });

    await createShutdownHandler(server, exit)();

    expect(calls).toEqual(['close', 'exit']);
    expect(exit).toHaveBeenCalledWith(0);
  });

  it('先等异步收尾再关服务再退出', async () => {
    const calls: string[] = [];
    const beforeClose = vi.fn(async () => {
      await Promise.resolve();
      calls.push('dispose');
    });
    const close = vi.fn((callback: (error?: Error) => void) => {
      calls.push('close');
      callback();
    });
    const server = { close } as unknown as Server;
    const exit = vi.fn(() => {
      calls.push('exit');
    });

    await createShutdownHandler(server, exit, beforeClose)();

    expect(calls).toEqual(['dispose', 'close', 'exit']);
    expect(exit).toHaveBeenCalledWith(0);
  });

  it('有在跑会话时先等落盘再关服务退出', async () => {
    const calls: string[] = [];
    const prepare = vi.fn(() => {
      calls.push('prepare');
      return Promise.resolve(2);
    });
    const waitForIdle = vi.fn((remaining: number, timeoutMs: number) => {
      calls.push('wait');
      expect(remaining).toBe(2);
      expect(timeoutMs).toBe(SHUTDOWN_SETTLE_TIMEOUT_MS);
      return Promise.resolve(true);
    });
    const server = {
      close: vi.fn((callback: (error?: Error) => void) => {
        calls.push('close');
        callback();
      }),
    } as unknown as Server;
    const exit = vi.fn(() => calls.push('exit'));

    await createShutdownHandler(
      server,
      exit,
      () => {
        calls.push('dispose');
      },
      { prepare, waitForIdle },
    )();

    expect(calls).toEqual(['prepare', 'wait', 'dispose', 'close', 'exit']);
    expect(exit).toHaveBeenCalledWith(0);
  });

  it('等到上限也没等到归零照样退', async () => {
    const calls: string[] = [];
    const waitForIdle = vi.fn(() => {
      calls.push('wait');
      return Promise.resolve(false);
    });
    const server = {
      close: vi.fn((callback: (error?: Error) => void) => {
        calls.push('close');
        callback();
      }),
    } as unknown as Server;
    const exit = vi.fn(() => calls.push('exit'));

    await createShutdownHandler(
      server,
      exit,
      () => {
        calls.push('dispose');
      },
      { prepare: () => 1, waitForIdle, timeoutMs: 10 },
    )();

    expect(calls).toEqual(['wait', 'dispose', 'close', 'exit']);
    expect(waitForIdle).toHaveBeenCalledWith(1, 10);
    expect(exit).toHaveBeenCalledWith(0);
  });

  it('没有在跑会话时不等待，直接关服务退出', async () => {
    const calls: string[] = [];
    const prepare = vi.fn(() => {
      calls.push('prepare');
      return 0;
    });
    const waitForIdle = vi.fn(() => {
      calls.push('wait');
      return true;
    });
    const server = {
      close: vi.fn((callback: (error?: Error) => void) => {
        calls.push('close');
        callback();
      }),
    } as unknown as Server;
    const exit = vi.fn(() => calls.push('exit'));

    await createShutdownHandler(server, exit, undefined, { prepare, waitForIdle })();

    expect(calls).toEqual(['prepare', 'close', 'exit']);
    expect(waitForIdle).not.toHaveBeenCalled();
    expect(exit).toHaveBeenCalledWith(0);
  });
});
