/**
 * 右栏对任务中心能做的几件事：取消、放回排队、重新打开、停下的接着做、翻已结束、导出报告，加上停下在跑的。
 * 停下以外的都带 requestId 发 center 命令，等 task-board/state 里 center.results（老后端是 lastResult）
 * 同一个 requestId 的回执；15 秒没回算失败。身份由外壳去掉、后端一律按本人收，能做什么由后端卡。
 * 停下走派活命令，见 stopTask。
 */
import { messageOf, type PluginHost } from '@host';
import { parseCenterTaskList, type CenterTaskItem } from './session';
import { FINISHED_PAGE } from './center-view';
import type { WatchDecision } from './watch-alert';

export type CenterActionResult =
  | { readonly ok: true; readonly reply: Readonly<Record<string, unknown>> }
  | { readonly ok: false; readonly reason: string };

type CenterAction =
  | 'cancel'
  | 'reassign'
  | 'reopen'
  | 'release'
  | 'finishedPage'
  | 'lookup'
  | 'pause'
  | 'resume'
  | 'report'
  | 'watchDecision';

const STATE_EVENT = 'task-board/state';
const WAIT_MS = 15_000;
let sequence = 0;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * 从 task-board/state 事件里认出这一条命令的回执；不是这一条回 null。
 * 先按编号查 results：几条命令前后脚回来时，lastResult 可能已经换成别人的。
 */
export function centerReplyOf(event: unknown, requestId: string): CenterActionResult | null {
  if (!isRecord(event)) return null;
  const state = isRecord(event['state']) ? event['state'] : event;
  const center = isRecord(state['center']) ? state['center'] : {};
  const results = isRecord(center['results']) ? center['results'] : {};
  const reply = results[requestId] ?? center['lastResult'];
  if (!isRecord(reply) || reply['requestId'] !== requestId) return null;
  if (reply['ok'] === true) return { ok: true, reply };
  const error = reply['error'];
  return { ok: false, reason: typeof error === 'string' && error !== '' ? error : '原因不明' };
}

/**
 * 命令发不出去时界面写的原因：外壳拒了、后端报了原因的照原文写（只留第一行，去掉 Electron 包的前缀），
 * 什么话都没带的才算真没连上。
 */
export function sendFailureReason(error: unknown): string {
  const raw = error instanceof Error ? error.message : typeof error === 'string' ? error : '';
  const line =
    raw
      .replace(/^Error invoking remote method '[^']*':\s*/u, '')
      .replace(/^(?:[A-Za-z]*Error:\s*)+/u, '')
      .split(/\r?\n/u)[0]
      ?.trim() ?? '';
  return line === '' ? '任务中心没连上' : line;
}

/**
 * 报错写成「没能做成什么：原因。下一步」：原因里已经说了怎么办（再试、再点、稍后、重新、去哪里）就不再补，
 * 只补用户真能做的那一步，不加空话。
 */
export function withNextStep(head: string, reason: string, next: string): string {
  const text = reason.trim().replace(/[。.！!；;，,]+$/u, '') || '原因不明';
  return /再试|再点|稍后|重新|去「/u.test(text) ? `${head}：${text}` : `${head}：${text}。${next}`;
}

/** 工作统计按成员那几行的名字：「主助手自做」「未派」原样，别的换成成员显示名，认不出的写「未知成员」。 */
export function reportMemberName(name: string, labelOf: (id: string) => string): string {
  if (name === '主助手自做' || name === '未派') return name;
  const id = name.trim();
  const label = id === '' ? '' : labelOf(id).trim();
  return label !== '' && label !== id ? label : '未知成员';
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
      finish({ ok: false, reason: sendFailureReason(error) });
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

/**
 * 看门狗预警的处置：继续等（顺延按后台默认，不传时长）、停掉这条命令、停掉会话。
 * 外壳只放 taskId、decision、requeue 三样，身份按本人收。
 */
export function decideWatch(
  host: PluginHost,
  taskId: string,
  decision: WatchDecision,
): Promise<CenterActionResult> {
  return sendCenterAction(host, 'watchDecision', { taskId, decision });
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

export type LookedUp =
  | { readonly ok: true; readonly tasks: readonly CenterTaskItem[] }
  | { readonly ok: false; readonly reason: string };

/** 按编号取这几件（含已结束的）的全量字段；任务中心里没有的不在回执里。一个编号都没给时不发。 */
export async function lookupTasks(host: PluginHost, taskIds: readonly string[]): Promise<LookedUp> {
  if (taskIds.length === 0) return { ok: true, tasks: [] };
  const result = await sendCenterAction(host, 'lookup', { taskIds: [...taskIds] });
  if (!result.ok) return result;
  return { ok: true, tasks: parseCenterTaskList(result.reply['tasks']) };
}

/** 「工作统计与导出」的三份全文：全部任务汇总、改动清单、今日工作记录。 */
export type ReportKind = 'handoff' | 'changes' | 'diary';

/** 三个导出按钮的先后。 */
export const REPORT_KINDS: readonly ReportKind[] = ['handoff', 'changes', 'diary'];

/** 按钮上和原因里叫什么、存成什么文件；日报的文件名以回执里带的为准（按日期起名）。 */
export const REPORT_INFO: Readonly<
  Record<ReportKind, { readonly name: string; readonly filename: string }>
> = {
  handoff: { name: '全部任务汇总', filename: '风-全部任务汇总.md' },
  changes: { name: '改动清单', filename: '风-改动清单.md' },
  diary: { name: '今日工作记录', filename: '风-今日工作记录.md' },
};

export type ReportFile =
  | { readonly ok: true; readonly filename: string; readonly text: string }
  | { readonly ok: false; readonly reason: string };

/** 回执里的全文：汇总和改动清单是一段文字，日报带文件名和正文；形状不对算没拿到。 */
export function reportFileOf(kind: ReportKind, report: unknown): ReportFile {
  const { filename } = REPORT_INFO[kind];
  if (kind !== 'diary') {
    return typeof report === 'string'
      ? { ok: true, filename, text: report }
      : { ok: false, reason: `任务中心返回的「导出${REPORT_INFO[kind].name}」缺了正文` };
  }
  if (!isRecord(report) || typeof report['text'] !== 'string') {
    return { ok: false, reason: `任务中心返回的「导出${REPORT_INFO[kind].name}」缺了正文` };
  }
  const named = report['filename'];
  return {
    ok: true,
    filename: typeof named === 'string' && named.trim() !== '' ? named : filename,
    text: report['text'],
  };
}

/** 点了才向任务中心要这一份全文：状态广播里只有统计，三份全文不再随状态发。 */
export async function fetchReport(host: PluginHost, kind: ReportKind): Promise<ReportFile> {
  const result = await sendCenterAction(host, 'report', { kind });
  if (!result.ok) return result;
  return reportFileOf(kind, result.reply['report']);
}

/** 没导出成的那句：原因里已经说了怎么办就不再补，没说就请人再点一次同一个按钮。 */
export function reportProblemText(kind: ReportKind, reason: string): string {
  const { name } = REPORT_INFO[kind];
  const text = reason.trim().replace(/[。.！!；;，,]+$/u, '') || '原因不明';
  return /再试|再点|稍后/u.test(text)
    ? `没能导出${name}：${text}`
    : `没能导出${name}：${text}。再点一次「导出${name}」试试`;
}

/** 导出一份：拿到全文交给 save 存成文件，回空串；拿不到不存，回写在按钮旁的那句原因。 */
export async function exportReport(
  host: PluginHost,
  kind: ReportKind,
  save: (filename: string, text: string) => void,
): Promise<string> {
  const file = await fetchReport(host, kind);
  if (!file.ok) return reportProblemText(kind, file.reason);
  save(file.filename, file.text);
  return '';
}
