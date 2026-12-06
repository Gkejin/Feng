import type { Server } from 'node:http';
import { prepareForBaseShutdown, waitForBaseShutdownIdle } from './http';
import { log } from './log';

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

/**
 * 默认的等会话：对外是 (会话数, 超时毫秒)，http 里的 waitForBaseShutdownIdle 却是 (超时毫秒, 会话数)。
 * 直接把后者传下去会把会话数当成毫秒、超时当成会话数，一秒都不等就返回，所以在这里把顺序换过来。
 */
function waitForSettle(remaining: number, timeoutMs: number): Promise<boolean> {
  return waitForBaseShutdownIdle(timeoutMs, remaining);
}

export function createShutdownHandler(
  server: Server,
  exit: (code: number) => void,
  beforeClose: () => void | Promise<void> = () => undefined,
  options: ShutdownOptions = {},
): () => Promise<void> {
  const prepare = options.prepare ?? prepareForBaseShutdown;
  const waitForIdle = options.waitForIdle ?? waitForSettle;
  const timeoutMs = options.timeoutMs ?? SHUTDOWN_SETTLE_TIMEOUT_MS;
  return async () => {
    let exited = false;
    const exitOnce = (code: number): void => {
      if (exited) {
        return;
      }
      exited = true;
      exit(code);
    };
    try {
      const remaining = await prepare();
      if (remaining > 0) {
        const idle = await waitForIdle(remaining, timeoutMs);
        if (idle === false) {
          // 等到上限还没归零也往下关库，但要留下这一笔，免得在跑的轮次静默丢落盘。
          log.error('base:shutdown', `还有 ${remaining} 个会话没收完，没等到归零就往下关库`);
        }
      }
    } catch (error: unknown) {
      // 准备或等会话这一步出错也往下走：往后关服和退出不能被它挡住。
      log.error('base:shutdown', error);
    }
    try {
      await beforeClose();
    } catch (error: unknown) {
      // 收尾里某一步失败只丢它自己，服务照关、进程照退。
      log.error('base:shutdown', error);
    }
    await new Promise<void>((resolve) => {
      try {
        server.close((error) => {
          if (error) {
            log.error('base:shutdown', error);
          }
          resolve();
        });
      } catch (error: unknown) {
        log.error('base:shutdown', error);
        resolve();
      }
    });
    exitOnce(0);
  };
}
