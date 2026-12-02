/**
 * 界面发新任务：只送标题和一句补充，后端按用户身份收，写得粗的标「等主助手拆」。
 * 带 requestId 发 center/publish，等 task-board/state 里 center.lastResult 同一个 requestId 的回执。
 */
import type { PluginHost } from '@host';

export type NewTaskResult =
  { readonly ok: true; readonly id: string } | { readonly ok: false; readonly reason: string };

const STATE_EVENT = 'task-board/state';
const WAIT_MS = 15_000;
/** 标题是任务列表里一行的字，太长折成几行看不清；再长的放进补充说明。 */
export const TITLE_MAX = 120;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** 标题去掉首尾空白后为空就不能发：只打空格也算没写。 */
export function titleProblem(title: string): string {
  const text = title.trim();
  if (text === '') return '先写一句要做什么';
  if ([...text].length > TITLE_MAX) return `标题最多 ${String(TITLE_MAX)} 个字，多的写进补充说明`;
  return '';
}

/** 从 task-board/state 事件里认出这次发布的回执；不是这一条返回 null。 */
export function publishReplyOf(event: unknown, requestId: string): NewTaskResult | null {
  if (!isRecord(event)) return null;
  const state = isRecord(event['state']) ? event['state'] : event;
  const center = isRecord(state['center']) ? state['center'] : {};
  const reply = center['lastResult'];
  if (!isRecord(reply) || reply['requestId'] !== requestId) return null;
  if (reply['ok'] === true) {
    const task = isRecord(reply['task']) ? reply['task'] : {};
    const id = typeof task['id'] === 'string' ? task['id'] : '';
    return { ok: true, id };
  }
  const error = reply['error'];
  return { ok: false, reason: typeof error === 'string' && error !== '' ? error : '原因不明' };
}

let sequence = 0;

export function publishTask(host: PluginHost, title: string, goal: string): Promise<NewTaskResult> {
  sequence += 1;
  const requestId = `new-task-${Date.now().toString(36)}-${String(sequence)}`;
  const input: Record<string, unknown> = { title: title.trim() };
  if (goal.trim() !== '') input['goal'] = goal.trim();
  return new Promise((resolve) => {
    let settled = false;
    const finish = (result: NewTaskResult): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      stop();
      resolve(result);
    };
    const stop = host.events.on(STATE_EVENT, (event) => {
      const reply = publishReplyOf(event, requestId);
      if (reply !== null) finish(reply);
    });
    const timer = setTimeout(
      () => finish({ ok: false, reason: '任务中心一直没回话，再试一次' }),
      WAIT_MS,
    );
    host.backend
      .command({ op: 'center', action: 'publish', input, requestId })
      .catch((error: unknown) => {
        host.log.error('新任务没发出去', error);
        finish({ ok: false, reason: '任务中心没连上' });
      });
  });
}
