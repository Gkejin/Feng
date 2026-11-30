/**
 * 宿主跨进程 RPC（M4-隔3）：请求/响应/事件三种消息、超时、事件序号。
 *
 * 基座与插件宿主共用这一层：两边都给一个 send 函数，request() 按 requestId
 * 匹配回包，超时返回带错误码的 AppError 而不占住事件循环；事件按单调序号
 * 投递，断裂只报一次并重订阅（由调用方接 onGap）。进程退出时 reject 所有在途。
 */
import {
  AppError,
  HOST_ERROR_GONE,
  HOST_ERROR_TIMEOUT,
  HOST_RPC_TIMEOUT_MS,
  parseHostEvent,
  parseHostResponse,
  type HostEventMessage,
  type HostRequestMessage,
} from '@feng/contracts';

export type HostSend = (message: unknown) => void;

export interface RpcClientOptions {
  readonly send: HostSend;
  readonly pluginId: string;
  readonly timeoutMs?: number;
  /** 事件序号断裂时回调，调用方据此重订阅。 */
  readonly onGap?: (expected: number, actual: number) => void;
  readonly onEvent?: (event: HostEventMessage) => void;
}

interface Pending {
  readonly resolve: (value: unknown) => void;
  readonly reject: (error: unknown) => void;
  readonly timer: NodeJS.Timeout;
}

export interface RpcClient {
  request(channel: string, payload?: unknown): Promise<unknown>;
  /** 喂入对方发来的消息：响应与事件各归其位。 */
  receive(message: unknown): void;
  /** 对方断开：在途请求全部以 HOST_GONE 拒绝，序号归零。 */
  disconnect(reason: string): void;
  readonly pendingCount: number;
  readonly lastSeq: number;
}

export function createRpcClient(options: RpcClientOptions): RpcClient {
  const pending = new Map<string, Pending>();
  let counter = 0;
  let lastSeq = 0;
  let gone = false;
  let goneReason = '';
  const timeoutMs = options.timeoutMs ?? HOST_RPC_TIMEOUT_MS;

  function rejectAll(): void {
    for (const [requestId, entry] of pending) {
      clearTimeout(entry.timer);
      pending.delete(requestId);
      entry.reject(
        new AppError(HOST_ERROR_GONE, `插件 ${options.pluginId} 的宿主已退出：${goneReason}`),
      );
    }
  }

  return {
    request(channel: string, payload?: unknown): Promise<unknown> {
      if (gone) {
        return Promise.reject(
          new AppError(HOST_ERROR_GONE, `插件 ${options.pluginId} 的宿主已退出：${goneReason}`),
        );
      }
      counter += 1;
      const requestId = `${options.pluginId}-${process.pid}-${counter}`;
      const message: HostRequestMessage = {
        type: 'host/request',
        pluginId: options.pluginId,
        requestId,
        channel,
        ...(payload === undefined ? {} : { payload }),
      };
      return new Promise<unknown>((resolve, reject) => {
        const timer = setTimeout(() => {
          pending.delete(requestId);
          reject(
            new AppError(
              HOST_ERROR_TIMEOUT,
              `插件 ${options.pluginId} 的 ${channel} 调用超时（${timeoutMs}ms）`,
            ),
          );
        }, timeoutMs);
        pending.set(requestId, { resolve, reject, timer });
        try {
          options.send(message);
        } catch (error: unknown) {
          const entry = pending.get(requestId);
          if (entry !== undefined) {
            clearTimeout(entry.timer);
            pending.delete(requestId);
          }
          reject(
            new AppError(
              HOST_ERROR_GONE,
              `插件 ${options.pluginId} 的消息发送失败：${String(error)}`,
            ),
          );
        }
      });
    },
    receive(message: unknown): void {
      const response = parseHostResponse(message);
      if (response !== null) {
        const entry = pending.get(response.requestId);
        if (entry === undefined) {
          return;
        }
        clearTimeout(entry.timer);
        pending.delete(response.requestId);
        if (response.ok) {
          entry.resolve(response.result);
        } else {
          const failure = response.error;
          entry.reject(
            new AppError(
              failure?.code ?? HOST_ERROR_GONE,
              failure?.message ?? `插件 ${options.pluginId} 的调用失败`,
            ),
          );
        }
        return;
      }
      const event = parseHostEvent(message);
      if (event !== null) {
        if (lastSeq > 0 && event.seq !== lastSeq + 1) {
          options.onGap?.(lastSeq + 1, event.seq);
        }
        lastSeq = event.seq;
        options.onEvent?.(event);
      }
    },
    disconnect(reason: string): void {
      if (gone) {
        return;
      }
      gone = true;
      goneReason = reason;
      rejectAll();
    },
    get pendingCount(): number {
      return pending.size;
    },
    get lastSeq(): number {
      return lastSeq;
    },
  };
}
