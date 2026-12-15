/**
 * 随手记界面跟插件后端说话：发 quick-memo/command（带 requestId），等 quick-memo/state 里同一个 requestId 的回执。
 * 回执的解析写成纯函数，单测直接引。
 */
import type { PluginHost } from '@host';
import {
  QUICK_MEMO_CHANGING_OPS,
  QUICK_MEMO_MAX_TEXT_LENGTH,
  QUICK_MEMO_OPS,
  QUICK_MEMO_STATE_EVENT,
  QUICK_MEMO_STATUSES,
  quickMemoTextLength,
  type QuickMemoOp,
  type QuickMemoStatus,
} from '@feng/contracts';

// 事件名、状态名、命令名、长度上限都取 contracts 那一份，外壳和插件后端用的是同一份。
export const STATE_EVENT = QUICK_MEMO_STATE_EVENT;
/** 读写本机一个小文件，正常一两百毫秒内就回；任务中心收草稿也很快。 */
export const REPLY_TIMEOUT_MS = 15_000;

export type MemoStatus = QuickMemoStatus;
export const STATUSES: readonly MemoStatus[] = QUICK_MEMO_STATUSES;

export interface MemoSource {
  readonly title: string;
  readonly app: string;
}

export interface MemoEntry {
  readonly id: string;
  readonly text: string;
  readonly createdAt: number;
  readonly updatedAt: number;
  readonly status: MemoStatus;
  readonly project: string;
  readonly source: MemoSource | null;
  readonly attachments: readonly string[];
}

export type StatusCounts = Readonly<Record<MemoStatus, number>>;
export const EMPTY_COUNTS: StatusCounts = { pending: 0, dispatched: 0, archived: 0, trashed: 0 };

export interface ProjectChoices {
  /** 项目工作台登记的项目名；没装、关着或读不出来时是空的。 */
  readonly registry: readonly string[];
  readonly registryAvailable: boolean;
  /** 以前记过的项目标签，不含已在登记清单里的。 */
  readonly history: readonly string[];
  readonly taskCenterAvailable: boolean;
}

export const NO_PROJECTS: ProjectChoices = {
  registry: [],
  registryAvailable: false,
  history: [],
  taskCenterAvailable: false,
};

export type Reply =
  | { readonly ok: true; readonly fields: Readonly<Record<string, unknown>> }
  | { readonly ok: false; readonly error: string };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function finite(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0;
}

function strings(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((item): item is string => typeof item === 'string' && item !== '')
    : [];
}

export const TIMEOUT_TEXT = '随手记没有响应，再试一次；一直这样就重启风';
export const NOT_READY_TEXT = '随手记还没准备好，稍等一下再试；一直这样就重启风';

/** 正文上限（按字算，和外壳、后端同一份）；发之前先拦，超长的不往基座送。 */
export const MAX_TEXT_LENGTH = QUICK_MEMO_MAX_TEXT_LENGTH;
export const TEXT_TOO_LONG_TEXT = `一条最多 ${String(MAX_TEXT_LENGTH)} 字，先删短一点或拆成几条`;

/** 新增、修改带的正文超了上限给提示文字，没超给 null。 */
export function textTooLong(fields: Readonly<Record<string, unknown>>): string | null {
  const text = fields['text'];
  return typeof text === 'string' && quickMemoTextLength(text) > MAX_TEXT_LENGTH
    ? TEXT_TOO_LONG_TEXT
    : null;
}

/** 命令没发出去的原因：壳报「内容太大」就照实给，别的按「没准备好」说。 */
export function sendFailureText(error: unknown): string {
  const message = error instanceof Error ? error.message : typeof error === 'string' ? error : '';
  const at = message.indexOf('这条内容太大');
  return at >= 0 ? message.slice(at) : NOT_READY_TEXT;
}

/** 从 quick-memo/state 事件里认出某个 requestId 的回执；不是这一条返回 null。 */
export function replyOf(event: unknown, requestId: string): Reply | null {
  if (!isRecord(event)) return null;
  const state = isRecord(event['state']) ? event['state'] : event;
  if (state['requestId'] !== requestId) return null;
  if (state['ok'] === true) return { ok: true, fields: state };
  const error = typeof state['error'] === 'string' && state['error'] !== '' ? state['error'] : '';
  return { ok: false, error: error === '' ? '出了没认出来的错，再试一次' : error };
}

/** 回执里的一条随手记：只留界面认得的字段，缺 id 或正文的丢掉。 */
export function entryOf(value: unknown): MemoEntry | null {
  if (!isRecord(value) || typeof value['id'] !== 'string' || value['id'] === '') return null;
  if (typeof value['text'] !== 'string') return null;
  const status = STATUSES.includes(value['status'] as MemoStatus)
    ? (value['status'] as MemoStatus)
    : 'pending';
  const rawSource = value['source'];
  const source =
    isRecord(rawSource) &&
    (typeof rawSource['title'] === 'string' || typeof rawSource['app'] === 'string')
      ? {
          title: typeof rawSource['title'] === 'string' ? rawSource['title'] : '',
          app: typeof rawSource['app'] === 'string' ? rawSource['app'] : '',
        }
      : null;
  return {
    id: value['id'],
    text: value['text'],
    createdAt: finite(value['createdAt']),
    updatedAt: finite(value['updatedAt']),
    status,
    project: typeof value['project'] === 'string' ? value['project'] : '',
    source: source !== null && source.title === '' && source.app === '' ? null : source,
    attachments: strings(value['attachments']).filter((path) => path.startsWith('附件/')),
  };
}

export function entriesOf(value: unknown): MemoEntry[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((item) => {
    const entry = entryOf(item);
    return entry === null ? [] : [entry];
  });
}

export function countsOf(value: unknown): StatusCounts {
  if (!isRecord(value)) return EMPTY_COUNTS;
  return {
    pending: finite(value['pending']),
    dispatched: finite(value['dispatched']),
    archived: finite(value['archived']),
    trashed: finite(value['trashed']),
  };
}

export function projectsOf(fields: Readonly<Record<string, unknown>>): ProjectChoices {
  return {
    registry: strings(fields['registry']),
    registryAvailable: fields['registryAvailable'] === true,
    history: strings(fields['history']),
    taskCenterAvailable: fields['taskCenterAvailable'] === true,
  };
}

/** 会改动列表的几种操作：别处（速记小窗、另一个窗口）做成了，整页要重新读一遍。 */
const CHANGING_OPS = new Set<string>(QUICK_MEMO_CHANGING_OPS);

/** 这条状态事件是不是「列表变了」：成功的改动操作才算，读操作和失败的不算。 */
export function changesList(event: unknown): boolean {
  if (!isRecord(event)) return false;
  const state = isRecord(event['state']) ? event['state'] : event;
  if (state['ok'] !== true || typeof state['op'] !== 'string') return false;
  if (state['op'] === QUICK_MEMO_OPS.taskDraft) return state['published'] === true;
  return CHANGING_OPS.has(state['op']);
}

let sequence = 0;

/** 发一条命令，等它的回执；超时、发不出去都回 ok:false，不抛。 */
export function ask(
  host: PluginHost,
  op: QuickMemoOp,
  fields: Record<string, unknown> = {},
  timeoutMs: number = REPLY_TIMEOUT_MS,
): Promise<Reply> {
  const tooLong = textTooLong(fields);
  if (tooLong !== null) return Promise.resolve({ ok: false, error: tooLong });
  sequence += 1;
  const requestId = `quick-memo-page-${Date.now().toString(36)}-${String(sequence)}`;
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
    const timer = setTimeout(() => finish({ ok: false, error: TIMEOUT_TEXT }), timeoutMs);
    host.backend.command({ ...fields, op, requestId }).catch((error: unknown) => {
      host.log.error(`随手记命令 ${op} 没发出去`, error);
      finish({ ok: false, error: sendFailureText(error) });
    });
  });
}
