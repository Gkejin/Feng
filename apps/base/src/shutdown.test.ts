import type { Server } from 'node:http';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { prepareForBaseShutdown, waitForBaseShutdownIdle } from './http';
import { log } from './log';
import { createShutdownHandler, SHUTDOWN_SETTLE_TIMEOUT_MS } from './shutdown';

vi.mock('./http', () => ({
  prepareForBaseShutdown: vi.fn(() => 0),
  waitForBaseShutdownIdle: vi.fn((): Promise<boolean> => Promise.resolve(true)),
}));
const errorSpy = vi.spyOn(log, 'error').mockImplementation(() => undefined);

describe('优雅关闭', () => {
  beforeEach(() => {
    vi.mocked(prepareForBaseShutdown).mockReset();
    vi.mocked(prepareForBaseShutdown).mockReturnValue(Promise.resolve(0));
    vi.mocked(waitForBaseShutdownIdle).mockReset();
    vi.mocked(waitForBaseShutdownIdle).mockResolvedValue(true);
    errorSpy.mockClear();
  });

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

  it('等会话没等到归零时写一条错误日志说明还有会话没收完', async () => {
    const waitForIdle = vi.fn(() => Promise.resolve(false));
    const server = {
      close: vi.fn((callback: (error?: Error) => void) => callback()),
    } as unknown as Server;
    const exit = vi.fn();

    await createShutdownHandler(server, exit, undefined, {
      prepare: () => 2,
      waitForIdle,
      timeoutMs: 10,
    })();

    expect(errorSpy).toHaveBeenCalledTimes(1);
    expect(String(errorSpy.mock.calls[0]?.[1])).toMatch(/还有 2 个会话没收完/);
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

  it('不传 waitForIdle 时按超时毫秒和会话数去等会话', async () => {
    vi.mocked(prepareForBaseShutdown).mockReturnValue(Promise.resolve(3));
    vi.mocked(waitForBaseShutdownIdle).mockResolvedValue(true);
    const close = vi.fn((callback: (error?: Error) => void) => callback());
    const server = { close } as unknown as Server;
    const exit = vi.fn();

    await createShutdownHandler(server, exit)();

    expect(waitForBaseShutdownIdle).toHaveBeenCalledTimes(1);
    expect(vi.mocked(waitForBaseShutdownIdle).mock.calls[0]).toEqual([
      SHUTDOWN_SETTLE_TIMEOUT_MS,
      3,
    ]);
    expect(close).toHaveBeenCalledTimes(1);
    expect(exit).toHaveBeenCalledWith(0);
  });

  it('beforeClose 抛错时照样关服务并退出', async () => {
    const calls: string[] = [];
    const beforeClose = vi.fn(() => {
      calls.push('dispose');
      throw new Error('收尾失败');
    });
    const close = vi.fn((callback: (error?: Error) => void) => {
      calls.push('close');
      callback();
    });
    const server = { close } as unknown as Server;
    const exit = vi.fn(() => calls.push('exit'));

    await createShutdownHandler(server, exit, beforeClose)();

    expect(calls).toEqual(['dispose', 'close', 'exit']);
    expect(close).toHaveBeenCalledTimes(1);
    expect(exit).toHaveBeenCalledTimes(1);
    expect(exit).toHaveBeenCalledWith(0);
  });

  it('server.close 回调带错误时仍然退出一次', async () => {
    const close = vi.fn((callback: (error?: Error) => void) => {
      callback(new Error('端口没关干净'));
    });
    const server = { close } as unknown as Server;
    const exit = vi.fn();

    await createShutdownHandler(server, exit)();

    expect(close).toHaveBeenCalledTimes(1);
    expect(exit).toHaveBeenCalledTimes(1);
    expect(exit).toHaveBeenCalledWith(0);
  });
});
