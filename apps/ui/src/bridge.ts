import {
  buildBridgeReply,
  isTrustedBridgeSource,
  parseBridgeRequest,
  pluginBridgeOrigin,
  type BridgeReply,
  type BridgeRequest,
} from '@feng/contracts';

function nonceOf(value: unknown): string {
  if (typeof value === 'object' && value !== null) {
    const nonce = (value as Record<string, unknown>)['nonce'];
    return typeof nonce === 'string' ? nonce : '';
  }
  return '';
}

export interface BridgeEventLike {
  readonly source: unknown;
  readonly origin: string;
  readonly data: unknown;
}

export interface BridgeHostOptions {
  readonly pluginId: string;
  readonly contentWindow: unknown;
  readonly send: (reply: BridgeReply, targetOrigin: string) => void;
  readonly handler: (request: BridgeRequest) => unknown;
  readonly nonce: string;
  /** sandbox 帧是 opaque origin，回包目标只能写 '*'；身份靠 nonce 校验。 */
  readonly targetOrigin?: string;
  readonly timeoutMs?: number;
  readonly maxConcurrent?: number;
}

export interface BridgeHost {
  receive(event: BridgeEventLike): Promise<void>;
  close(): void;
}

/** 宿主侧桥：只收来自本插件 iframe 的消息，方法白名单、体量、超时与并发都在这里挡。 */
export function createPluginBridge(options: BridgeHostOptions): BridgeHost {
  const { pluginId, contentWindow, send, handler, nonce } = options;
  const timeoutMs = options.timeoutMs ?? 3000;
  const maxConcurrent = options.maxConcurrent ?? 4;
  const targetOrigin = options.targetOrigin ?? pluginBridgeOrigin(pluginId) ?? 'plugin://invalid';
  const timers = new Set<ReturnType<typeof setTimeout>>();
  const cancels = new Set<(reason: Error) => void>();
  let inFlight = 0;
  let closed = false;

  function reply(id: string, ok: boolean, data?: unknown, code?: string, message?: string): void {
    send(buildBridgeReply(id, ok, data, code, message), targetOrigin);
  }

  function messageId(data: unknown): string {
    if (typeof data === 'object' && data !== null) {
      const id = (data as Record<string, unknown>)['id'];
      if (typeof id === 'string') {
        return id;
      }
    }
    return 'unknown';
  }

  return {
    async receive(event: BridgeEventLike): Promise<void> {
      if (closed) {
        return;
      }
      const request = parseBridgeRequest(event.data);
      if (
        !isTrustedBridgeSource(
          event.source,
          event.origin,
          contentWindow,
          pluginId,
          nonceOf(event.data),
          nonce,
        )
      ) {
        reply(
          messageId(event.data),
          false,
          undefined,
          'bridge-untrusted-source',
          '消息来源不被允许',
        );
        return;
      }
      if (request === null) {
        reply(
          messageId(event.data),
          false,
          undefined,
          'invalid-bridge-request',
          '桥消息格式不对或超过 64KB',
        );
        return;
      }
      if (inFlight >= maxConcurrent) {
        reply(request.id, false, undefined, 'bridge-busy', '同时进行的桥调用太多');
        return;
      }

      inFlight += 1;
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        const result = await Promise.race([
          Promise.resolve().then(() => handler(request)),
          new Promise<never>((_resolve, reject) => {
            cancels.add(reject);
            timer = setTimeout(() => reject(new Error('bridge-timeout')), timeoutMs);
            timers.add(timer);
          }),
        ]);
        reply(request.id, true, result);
      } catch (error: unknown) {
        const isTimeout = error instanceof Error && error.message === 'bridge-timeout';
        reply(
          request.id,
          false,
          undefined,
          isTimeout ? 'bridge-timeout' : 'bridge-closed',
          isTimeout ? '桥调用超时' : '插件桥已关闭或处理器出错',
        );
      } finally {
        if (timer !== undefined) {
          clearTimeout(timer);
          timers.delete(timer);
        }
        cancels.clear();
        inFlight -= 1;
      }
    },
    close() {
      closed = true;
      for (const timer of timers) {
        clearTimeout(timer);
      }
      timers.clear();
      for (const cancel of cancels) {
        cancel(new Error('bridge-closed'));
      }
      cancels.clear();
    },
  };
}
