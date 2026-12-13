/**
 * 界面跟插件后端说话：发 novel/command（带 requestId），等 novel/state 里同一个 requestId 的回执；
 * 生成中的片段从 novel/event 收。请求或回执超过约 32 KB 时自动切段（基座连接单条上限 64 KB）。
 * 只依赖宿主给的 backend.command 和 events.on，不碰 window，也不碰 Electron。
 */
import type { NovelEvent } from '../../src/core/types';
import {
  OP_CALL,
  OP_PART,
  PART_BYTES,
  PartBuffer,
  STATE_EVENT,
  STREAM_EVENT,
  isRecord,
  jsonBytes,
  splitText,
} from '../../src/feng/protocol';

/** 宿主接口里这里用到的部分（和 @host 的 PluginHost 同形）。 */
export interface NovelTransport {
  readonly backend: { readonly command: (payload: Record<string, unknown>) => Promise<unknown> };
  readonly events: {
    readonly on: (type: string, listener: (event: Record<string, unknown>) => void) => () => void;
  };
}

export class NovelClientError extends Error {
  readonly kind: string;
  constructor(kind: string, message: string) {
    super(message);
    this.kind = kind;
    this.name = 'NovelClientError';
  }
}

export interface NovelClient {
  call<T = unknown>(method: string, params?: Record<string, unknown>): Promise<T>;
  onEvent(listener: (e: NovelEvent) => void): () => void;
  newRequestId(): string;
}

/** 要等模型写完的操作：一场戏分段写时可能要好几分钟。 */
const LONG_METHODS = new Set([
  'generateScene',
  'generateOpenings',
  'runModelReview',
  'reviseFlagged',
  'extractChapter',
  'suggestPremises',
  'buildStyleGuide',
  'styleTrial',
  'suggestArcs',
  'suggestChapters',
  'suggestScenes',
  'testProfile',
]);
const LONG_TIMEOUT_MS = 30 * 60_000;
const SHORT_TIMEOUT_MS = 60_000;

export function timeoutOf(method: string): number {
  return LONG_METHODS.has(method) ? LONG_TIMEOUT_MS : SHORT_TIMEOUT_MS;
}

type Response =
  { ok: true; result: unknown } | { ok: false; error: { kind: string; message: string } };

function responseOf(value: unknown): Response {
  if (isRecord(value) && value['ok'] === true) return { ok: true, result: value['result'] ?? null };
  if (isRecord(value) && value['ok'] === false) {
    const error = isRecord(value['error']) ? value['error'] : {};
    const kind = typeof error['kind'] === 'string' ? error['kind'] : 'internal';
    const message =
      typeof error['message'] === 'string' && error['message'] !== ''
        ? error['message']
        : '插件出了没认出来的错，再试一次';
    return { ok: false, error: { kind, message } };
  }
  return { ok: false, error: { kind: 'internal', message: '插件回的内容格式不对' } };
}

function isNovelEvent(value: unknown): value is NovelEvent {
  return (
    isRecord(value) && typeof value['type'] === 'string' && typeof value['requestId'] === 'string'
  );
}

let seq = 0;

export function createNovelClient(
  transport: NovelTransport,
  opts: { timeoutOf?: (method: string) => number } = {},
): NovelClient {
  const timeout = opts.timeoutOf ?? timeoutOf;
  return {
    call<T>(method: string, params: Record<string, unknown> = {}): Promise<T> {
      seq += 1;
      const requestId = `novel-${Date.now().toString(36)}-${seq}`;
      return new Promise<T>((resolve, reject) => {
        const buffer = new PartBuffer();
        let settled = false;
        const finish = (response: Response) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          stop();
          if (response.ok) resolve(response.result as T);
          else reject(new NovelClientError(response.error.kind, response.error.message));
        };
        const stop = transport.events.on(STATE_EVENT, (event) => {
          const state = isRecord(event['state']) ? event['state'] : event;
          if (state['requestId'] !== requestId) return;
          const part = state['part'];
          if (isRecord(part)) {
            try {
              const whole = buffer.add(
                requestId,
                Number(part['index']),
                Number(part['total']),
                typeof part['data'] === 'string' ? part['data'] : '',
              );
              if (whole !== null) finish(responseOf(JSON.parse(whole)));
            } catch {
              finish({
                ok: false,
                error: { kind: 'internal', message: '插件回的内容没收全，再试一次' },
              });
            }
            return;
          }
          finish(responseOf(state));
        });
        const timer = setTimeout(
          () =>
            finish({
              ok: false,
              error: { kind: 'timeout', message: '写小说插件没有响应，再试一次；一直这样就重启风' },
            }),
          timeout(method),
        );
        const sendFailed = () =>
          finish({
            ok: false,
            error: {
              kind: 'internal',
              message: '写小说插件还没准备好，稍等一下再试；一直这样就重启风',
            },
          });
        const body = { method, params };
        if (jsonBytes(body) <= PART_BYTES) {
          transport.backend.command({ op: OP_CALL, requestId, method, params }).catch(sendFailed);
          return;
        }
        const parts = splitText(JSON.stringify(body));
        void (async () => {
          try {
            for (let index = 0; index < parts.length; index += 1) {
              await transport.backend.command({
                op: OP_PART,
                requestId,
                index,
                total: parts.length,
                data: parts[index] ?? '',
              });
            }
          } catch {
            sendFailed();
          }
        })();
      });
    },
    onEvent(listener) {
      return transport.events.on(STREAM_EVENT, (event) => {
        const e = isRecord(event['event']) ? event['event'] : null;
        if (isNovelEvent(e)) listener(e);
      });
    },
    newRequestId() {
      seq += 1;
      return `ui-${Date.now().toString(36)}-${seq}`;
    },
  };
}
