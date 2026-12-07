/**
 * 右栏对任务中心能做的几件事：取消、放回排队、重新打开、停下的接着做、翻已结束，加上停下在跑的。
 * 停下以外的都带 requestId 发 center 命令，等 task-board/state 里 center.lastResult 同一个 requestId 的回执；
 * 15 秒没回算失败。身份由外壳去掉、后端一律按本人收，能做什么由后端卡。停下走派活命令，见 stopTask。
 */
import { messageOf, type PluginHost } from '@host';
import { parseCenterTaskList, type CenterTaskItem } from './session';
import { FINISHED_PAGE } from './center-view';

export type CenterActionResult =
  | { readonly ok: true; readonly reply: Readonly<Record<string, unknown>> }
  | { readonly ok: false; readonly reason: string };

type CenterAction =
  'cancel' | 'reassign' | 'reopen' | 'release' | 'finishedPage' | 'pause' | 'resume';

const STATE_EVENT = 'task-board/state';
const WAIT_MS = 15_000;
let sequence = 0;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** 从 task-board/state 事件里认出这一条命令的回执；不是这一条回 null。 */
export function centerReplyOf(event: unknown, requestId: string): CenterActionResult | null {
  if (!isRecord(event)) return null;
  const state = isRecord(event['state']) ? event['state'] : event;
  const center = isRecord(state['center']) ? state['center'] : {};
  const reply = center['lastResult'];
  if (!isRecord(reply) || reply['requestId'] !== requestId) return null;
  if (reply['ok'] === true) return { ok: true, reply };
  const error = reply['error'];
  return { ok: false, reason: typeof error === 'string' && error !== '' ? error : '原因不明' };
}

function sendCenterAction(
  host: PluginHost,
  action: CenterAction,
  input: Readonly<Record<string, unknown>>,
): Promise<CenterActionResult> {
  sequence += 1;
  const requestId = `center-${action}-${Date.now().toString(36)}-${String(sequence)}`;
  return new Promise((resolve) => {
    let settled = false;
    // 收尾要撤的监听和定时器：先挂监听再起定时器，回执来得再早也撤得干净。
    const cleanups: (() => void)[] = [];
    const finish = (result: CenterActionResult): void => {
      if (settled) return;
      settled = true;
      for (const cleanup of cleanups) cleanup();
      resolve(result);
    };
    cleanups.push(
      host.events.on(STATE_EVENT, (event) => {
        const reply = centerReplyOf(event, requestId);
        if (reply !== null) finish(reply);
      }),
    );
    const timer = setTimeout(
      () => finish({ ok: false, reason: '任务中心一直没回话，再试一次' }),
      WAIT_MS,
    );
    cleanups.push(() => clearTimeout(timer));
    host.backend.command({ op: 'center', action, input, requestId }).catch((error: unknown) => {
      host.log.error(`任务中心的「${action}」没发出去`, error);
      finish({ ok: false, reason: '任务中心没连上' });
    });
  });
}

export function cancelTask(host: PluginHost, taskId: string): Promise<CenterActionResult> {
  return sendCenterAction(host, 'cancel', { taskId, reason: '在任务中心点了取消' });
}

/** 卡住的放回排队，不换人。 */
export function requeueTask(host: PluginHost, taskId: string): Promise<CenterActionResult> {
  return sendCenterAction(host, 'reassign', { taskId });
}

/** 取消的重新打开，回到排队中。 */
export function reopenTask(host: PluginHost, taskId: string): Promise<CenterActionResult> {
  return sendCenterAction(host, 'reopen', { taskId });
}

/**
 * 「自动派给成员」开关：on 为 true 打开（resume），false 关掉（pause）。
 * 带 requestId 等回执：后端拒了（不是没连上）也要把原因带回来，不能当成办成了。
 */
export function setAutoDispatch(host: PluginHost, on: boolean): Promise<CenterActionResult> {
  return sendCenterAction(host, on ? 'resume' : 'pause', {});
}

/** 点过停下、停在队里的接着做：清掉停住，照常排队等派。 */
export function releaseTask(host: PluginHost, taskId: string): Promise<CenterActionResult> {
  return sendCenterAction(host, 'release', { taskId });
}

/**
 * 在跑的停下：派活停掉这件的会话、放回排队，做了一半的改动留在原处。
 * 派活命令不带回执：这里只管发没发出去，停没停成看任务中心状态，派活另发一条通知说清。
 */
export async function stopTask(
  host: PluginHost,
  taskId: string,
  sessionId: string,
): Promise<CenterActionResult> {
  try {
    await host.dispatch.command('stopTask', { taskId, sessionId });
    return { ok: true, reply: {} };
  } catch (error: unknown) {
    host.log.error('「停下」没发出去', error);
    return { ok: false, reason: messageOf(error) };
  }
}

export type FinishedPage =
  | { readonly ok: true; readonly total: number; readonly tasks: readonly CenterTaskItem[] }
  | { readonly ok: false; readonly reason: string };

/** 已结束的第几页（从 1 数），新的在前。 */
export async function fetchFinishedPage(host: PluginHost, page: number): Promise<FinishedPage> {
  const result = await sendCenterAction(host, 'finishedPage', { page, pageSize: FINISHED_PAGE });
  if (!result.ok) return result;
  const body = isRecord(result.reply['page']) ? result.reply['page'] : {};
  const total = body['total'];
  return {
    ok: true,
    total: typeof total === 'number' && Number.isFinite(total) ? total : 0,
    tasks: parseCenterTaskList(body['tasks']),
  };
}
