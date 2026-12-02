import type { Server } from 'node:http';
import { prepareForBaseShutdown, waitForBaseShutdownIdle } from './http';

/** 关停前先让派活插件收手，再给在跑的轮次最多一分钟落盘。 */
export const SHUTDOWN_SETTLE_TIMEOUT_MS = 60_000;

export interface ShutdownOptions {
  /** 准备收手并给在跑会话数；默认广播准备关停事件。 */
  readonly prepare?: () => number | Promise<number>;
  /** 等到会话归零或到点；默认听会话计数事件。 */
  readonly waitForIdle?: (remaining: number, timeoutMs: number) => boolean | Promise<boolean>;
  /** 最长等多久，默认 60 秒。 */
  readonly timeoutMs?: number;
}

export function createShutdownHandler(
  server: Server,
  exit: (code: number) => void,
  beforeClose: () => void | Promise<void> = () => undefined,
  options: ShutdownOptions = {},
): () => Promise<void> {
  const prepare = options.prepare ?? prepareForBaseShutdown;
  const waitForIdle = options.waitForIdle ?? waitForBaseShutdownIdle;
  const timeoutMs = options.timeoutMs ?? SHUTDOWN_SETTLE_TIMEOUT_MS;
  return async () => {
    const remaining = await prepare();
    if (remaining > 0) {
      await waitForIdle(remaining, timeoutMs);
    }
    await beforeClose();
    await new Promise<void>((resolve, reject) => {
      server.close((error) => (error ? reject(error) : resolve()));
    });
    exit(0);
  };
}
