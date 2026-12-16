/**
 * 项目页跟插件后端说话：发 projects/command（带 requestId），等 projects/state 里同一个 requestId 的回执。
 * 回执解析和超时选择是纯函数，单测直接引。
 */
import type { PluginHost } from '@host';

export const STATE_EVENT = 'projects/state';
/** 读写本机清单，正常一两百毫秒就回。 */
const REPLY_TIMEOUT_MS = 15_000;
/** 要等人在系统窗口里选文件夹，慢慢选也不算没响应。 */
const PICKER_TIMEOUT_MS = 10 * 60_000;
/** 全仓体检要把项目文件过一遍，大仓库要多等一会儿。 */
const GATE_TIMEOUT_MS = 5 * 60_000;
/** 在这台电脑上找项目：要把常放代码的几处往下翻两层，文件夹多时要几十秒。 */
const DISCOVER_TIMEOUT_MS = 2 * 60_000;

export type Reply =
  | { readonly ok: true; readonly fields: Record<string, unknown> }
  | { readonly ok: false; readonly error: string };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** 一条命令最多等多久：要弹选文件夹的按人选的工夫算，体检和找项目按翻文件夹算，别的按读写清单算。 */
export function replyTimeoutOf(op: string, fields: Record<string, unknown> = {}): number {
  if (fields['pick'] === true) return PICKER_TIMEOUT_MS;
  if (op === 'projects.gate') return GATE_TIMEOUT_MS;
  if (op === 'projects.discover') return DISCOVER_TIMEOUT_MS;
  return REPLY_TIMEOUT_MS;
}

export const TIMEOUT_TEXT = '项目清单没有响应，再试一次；一直这样就重启风';
export const UNKNOWN_TEXT = '出了没认出来的错，再试一次；一直这样就重启风';

/** 从 projects/state 事件里认出某个 requestId 的回执；不是这一条回 null。 */
export function replyOf(event: unknown, requestId: string): Reply | null {
  if (!isRecord(event)) return null;
  const state = isRecord(event['state']) ? event['state'] : event;
  if (state['requestId'] !== requestId || requestId === '') return null;
  if (state['ok'] === true) return { ok: true, fields: state };
  const error =
    typeof state['error'] === 'string' && state['error'] !== '' ? state['error'] : UNKNOWN_TEXT;
  return { ok: false, error };
}

/** 后端说清单变了（别的窗口登记、移出、体检完）：界面据此重读一次。 */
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
  const requestId = `projects-${Date.now().toString(36)}-${sequence}`;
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
      () => finish({ ok: false, error: TIMEOUT_TEXT }),
      replyTimeoutOf(op, fields),
    );
    host.backend.command({ ...fields, op, requestId }).catch((error: unknown) => {
      host.log.error(`项目命令 ${op} 没发出去`, error);
      finish({ ok: false, error: '项目清单还没准备好，稍等一下再试；一直这样就重启风' });
    });
  });
}
