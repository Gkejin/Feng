/**
 * 任务资料包和交付文件：界面只给任务编号（和文件相对路径），插件后端请外壳选文件夹、写盘、打开。
 * 发 task-board 命令时带 requestId，等 task-board/state 里 handoff 字段同一个 requestId 的回执。
 */
import type { PluginHost } from '@host';

export type HandoffResult =
  | {
      readonly ok: true;
      readonly folder: string;
      readonly copied: number;
      readonly missing: readonly string[];
    }
  | { readonly ok: false; readonly canceled?: true; readonly reason: string };

export type DeliveryFileAction = 'open' | 'reveal' | 'copyPath';

const STATE_EVENT = 'task-board/state';
/** 导出要等人选文件夹，给足 10 分钟；打开文件几秒就回。 */
const EXPORT_WAIT_MS = 10 * 60_000;
const FILE_WAIT_MS = 30_000;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function words(value: unknown, fallback: string): string {
  return typeof value === 'string' && value.trim() !== '' ? value : fallback;
}

/** 从 task-board/state 事件里认出某个 requestId 的回执；不是这一条返回 null。 */
export function handoffReplyOf(event: unknown, requestId: string): Record<string, unknown> | null {
  if (!isRecord(event)) return null;
  const state = isRecord(event['state']) ? event['state'] : event;
  const reply = state['handoff'];
  return isRecord(reply) && reply['requestId'] === requestId ? reply : null;
}

/** 后端回执换成界面用的结果：copied 后端给的是文件清单，界面只要个数。 */
export function exportResultOf(reply: Record<string, unknown>): HandoffResult {
  if (reply['ok'] === true) {
    const copied = reply['copied'];
    const missing = Array.isArray(reply['missing'])
      ? reply['missing'].filter((item): item is string => typeof item === 'string')
      : [];
    return {
      ok: true,
      folder: words(reply['folder'], ''),
      copied: Array.isArray(copied) ? copied.length : typeof copied === 'number' ? copied : 0,
      missing,
    };
  }
  if (reply['canceled'] === true) return { ok: false, canceled: true, reason: '没选存到哪' };
  return { ok: false, reason: words(reply['error'] ?? reply['reason'], '原因不明') };
}

let sequence = 0;

function ask(
  host: PluginHost,
  fields: Record<string, unknown>,
  waitMs: number,
): Promise<Record<string, unknown>> {
  sequence += 1;
  const requestId = `handoff-${Date.now().toString(36)}-${sequence}`;
  return new Promise((resolve) => {
    let settled = false;
    const finish = (reply: Record<string, unknown>): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      stop();
      resolve(reply);
    };
    const stop = host.events.on(STATE_EVENT, (event) => {
      const reply = handoffReplyOf(event, requestId);
      if (reply !== null) finish(reply);
    });
    const timer = setTimeout(
      () => finish({ ok: false, error: '任务中心一直没回话，再试一次' }),
      waitMs,
    );
    host.backend.command({ ...fields, requestId }).catch((error: unknown) => {
      host.log.error(`任务中心命令 ${String(fields['op'])} 没发出去`, error);
      finish({ ok: false, error: '任务中心没连上' });
    });
  });
}

export async function exportHandoff(host: PluginHost, taskId: string): Promise<HandoffResult> {
  return exportResultOf(await ask(host, { op: 'exportHandoff', taskId }, EXPORT_WAIT_MS));
}

export async function deliveryFile(
  host: PluginHost,
  taskId: string,
  relative: string,
  action: DeliveryFileAction,
): Promise<{ readonly ok: boolean; readonly reason?: string }> {
  const reply = await ask(host, { op: 'deliveryFile', taskId, relative, action }, FILE_WAIT_MS);
  return reply['ok'] === true
    ? { ok: true }
    : { ok: false, reason: words(reply['reason'] ?? reply['error'], '原因不明') };
}
