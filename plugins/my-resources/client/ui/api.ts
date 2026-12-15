/**
 * 「我的资源」整页跟插件后端说话：发 my-resources/command（带 requestId），等 my-resources/state 里同一个
 * requestId 的回执。回执解析是纯函数，单测直接引。
 */
import type { PluginHost } from '@host';

export const STATE_EVENT = 'my-resources/state';
/** 读写本机的一份小文件，正常一两百毫秒就回。 */
export const REPLY_TIMEOUT_MS = 15_000;

export type Reply =
  | { readonly ok: true; readonly fields: Record<string, unknown> }
  | { readonly ok: false; readonly error: string; readonly stale: boolean };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export const TIMEOUT_TEXT = '我的资源没有响应，再试一次；一直这样就重启风';
export const UNKNOWN_TEXT = '出了没认出来的错，再试一次；一直这样就重启风';
export const NOT_READY_TEXT =
  '我的资源还没准备好，稍等一下再试；一直这样就到插件中心看看它开着没有';

/** 从 my-resources/state 事件里认出某个 requestId 的回执；不是这一条回 null。 */
export function replyOf(event: unknown, requestId: string): Reply | null {
  if (!isRecord(event)) return null;
  const state = isRecord(event['state']) ? event['state'] : event;
  if (state['requestId'] !== requestId || requestId === '') return null;
  if (state['ok'] === true) return { ok: true, fields: state };
  const error =
    typeof state['error'] === 'string' && state['error'] !== '' ? state['error'] : UNKNOWN_TEXT;
  return { ok: false, error, stale: state['stale'] === true };
}

/** 后端说清单变了（别的窗口改过）：界面据此重读一次。 */
export function isChangeEvent(event: unknown): boolean {
  if (!isRecord(event)) return false;
  const state = isRecord(event['state']) ? event['state'] : event;
  return state['changed'] === true && state['requestId'] === '';
}

let sequence = 0;

/** 发一条命令，等它的回执；超时、发不出去都回 ok:false，不抛。 */
export function ask(
  host: PluginHost,
  op: string,
  fields: Record<string, unknown> = {},
): Promise<Reply> {
  sequence += 1;
  const requestId = `my-resources-${Date.now().toString(36)}-${String(sequence)}`;
  return new Promise<Reply>((resolve) => {
    let settled = false;
    const finish = (reply: Reply): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      stop();
      resolve(reply);
    };
    const stop = host.events.on(STATE_EVENT, (event) => {
      const reply = replyOf(event, requestId);
      if (reply !== null) finish(reply);
    });
    const timer = setTimeout(
      () => finish({ ok: false, error: TIMEOUT_TEXT, stale: false }),
      REPLY_TIMEOUT_MS,
    );
    host.backend.command({ ...fields, op, requestId }).catch((error: unknown) => {
      host.log.error(`我的资源命令 ${op} 没发出去`, error);
      finish({ ok: false, error: NOT_READY_TEXT, stale: false });
    });
  });
}
