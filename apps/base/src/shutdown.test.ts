import type { Server } from 'node:http';
import { describe, expect, it, vi } from 'vitest';
import { createShutdownHandler } from './shutdown';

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
});
