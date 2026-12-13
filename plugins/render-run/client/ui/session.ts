/**
 * 执行条插件的后端状态：确定性标记、详略开关和 S19 的还原。排队等发归群服务。
 * 确定性和还原按帧里的会话号分开存：两个会话同时跑时，B 的帧不换掉 A 的还原菜单和「等批准」。
 * 后端没给的数据就留空，界面不自己编造。
 */
import {
  createStore,
  serviceRef,
  useStore,
  type Dict,
  type Disposer,
  type PluginHost,
  type StoreApi,
} from '@host';
import { RENDER_RUN_SEND, type RenderRunSend } from '@host';
import type { Determinacy } from './work';

export interface DeterminacyData {
  readonly sessionId: string;
  readonly level: Determinacy;
  readonly summary: string;
}

export const EMPTY_DETERMINACY: DeterminacyData = { sessionId: '', level: '', summary: '' };

/** 按会话号分开存的一份：键是帧里的 sessionId（确定性那份是「群对话~成员」）。 */
export type BySession<T> = ReadonlyMap<string, T>;

export const DETERMINACY = serviceRef<{
  readonly store: StoreApi<BySession<DeterminacyData>>;
}>('render-run.determinacy');

/** 退文件那一路的结果：没退成时 reason 是派活回的原话（「没能退回文件：…」）。 */
export interface FileResult {
  readonly ok: boolean;
  readonly reason: string;
  readonly label: string;
}
/** 还原过的一次：从哪句话起、按什么方式；只收起对话时 file 为空。 */
export interface RestoreItem {
  readonly messageId: string;
  readonly mode: string;
  readonly at: number;
  readonly file: FileResult | null;
  readonly rewoundCount: number;
}
/** 正在还原的那次：退文件要等批准，等的时候界面照实说在等。 */
export interface RestoringItem {
  readonly messageId: string;
  readonly mode: string;
  readonly since: number;
}
/** 菜单打开时问回来的：这句能不能退文件。retry 是没等到回应，关掉菜单再问一次。 */
export interface RestoreOption {
  readonly ok: boolean;
  readonly reason: string;
  readonly label: string;
  readonly createdAt: number;
  readonly retry: boolean;
  readonly checkedAt: number;
}
export interface S19Data {
  readonly restores: readonly RestoreItem[];
  readonly restoring: RestoringItem | null;
  /** 按消息编号存。 */
  readonly restoreOptions: Readonly<Record<string, RestoreOption>>;
}

export const EMPTY_S19: S19Data = {
  restores: [],
  restoring: null,
  restoreOptions: {},
};

/** 两份按会话存的状态：一帧只换它自己那个会话的那一格。 */
export interface RunState {
  readonly determinacy: BySession<DeterminacyData>;
  readonly s19: BySession<S19Data>;
}

export const EMPTY_RUN: RunState = { determinacy: new Map(), s19: new Map() };

interface Session {
  readonly determinacy: StoreApi<BySession<DeterminacyData>>;
  readonly s19: StoreApi<BySession<S19Data>>;
  readonly host: PluginHost;
}

let current: Session | null = null;

function live(): Session {
  if (current === null) {
    throw new Error('执行条插件还没装上');
  }
  return current;
}

/** 这个会话的确定性标记；没来过帧的会话取空的。 */
export function determinacyFor(
  all: BySession<DeterminacyData>,
  sessionId: string,
): DeterminacyData {
  return all.get(sessionId) ?? EMPTY_DETERMINACY;
}

/** 这个会话的还原状态；没来过帧的会话取空的。 */
export function s19For(all: BySession<S19Data>, sessionId: string): S19Data {
  return all.get(sessionId) ?? EMPTY_S19;
}

/** 收起那一行只知道从哪句起：取在等退这句、或记着退过这句的那个会话。 */
export function s19ForMessage(all: BySession<S19Data>, messageId: string): S19Data {
  for (const data of all.values()) {
    if (
      data.restoring?.messageId === messageId ||
      data.restores.some((item) => item.messageId === messageId)
    ) {
      return data;
    }
  }
  return EMPTY_S19;
}

/** 按会话号取：别的会话来帧时取到的还是同一个对象，界面不跟着重画。 */
export function useDeterminacy(sessionId: string): DeterminacyData {
  return useStore(live().determinacy, (all) => determinacyFor(all, sessionId));
}

export function useS19(sessionId: string): S19Data {
  return useStore(live().s19, (all) => s19For(all, sessionId));
}

export function useS19ForMessage(messageId: string): S19Data {
  return useStore(live().s19, (all) => s19ForMessage(all, messageId));
}

function levelOf(value: unknown): Determinacy {
  return value === 'certain' || value === 'likely' || value === 'uncertain' ? value : '';
}

function textOf(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

function numberOf(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0;
}

function dictOf(value: unknown): Dict | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Dict)
    : null;
}

function fileOf(value: unknown): FileResult | null {
  const record = dictOf(value);
  if (record === null) {
    return null;
  }
  return {
    ok: record['ok'] === true,
    reason: textOf(record['reason']),
    label: textOf(record['label']),
  };
}

function optionOf(value: unknown): RestoreOption | null {
  const record = dictOf(value);
  const file = dictOf(record?.['file']);
  if (record === null || file === null) {
    return null;
  }
  return {
    ok: file['ok'] === true,
    reason: textOf(file['reason']),
    label: textOf(file['label']),
    createdAt: numberOf(file['createdAt']),
    retry: file['retry'] === true,
    checkedAt: numberOf(record['checkedAt']),
  };
}

function dataOf(state: Dict): S19Data {
  const restores = Array.isArray(state['restores']) ? (state['restores'] as unknown[]) : [];
  const restoring = dictOf(state['restoring']);
  const options: Record<string, RestoreOption> = {};
  for (const [messageId, value] of Object.entries(dictOf(state['restoreOptions']) ?? {})) {
    const option = optionOf(value);
    if (option !== null) {
      options[messageId] = option;
    }
  }
  return {
    restores: restores.flatMap((value) => {
      const entry = dictOf(value);
      return entry === null
        ? []
        : [
            {
              messageId: textOf(entry['messageId']),
              mode: textOf(entry['mode']),
              at: numberOf(entry['at']),
              // 服务端每次都写 files，只收起对话那次也写个空的成功，这里按方式滤掉。
              file: entry['mode'] === 'conversation' ? null : fileOf(entry['files']),
              rewoundCount: numberOf(entry['rewoundCount']),
            },
          ];
    }),
    restoring:
      restoring === null || textOf(restoring['messageId']) === ''
        ? null
        : {
            messageId: textOf(restoring['messageId']),
            mode: textOf(restoring['mode']),
            since: numberOf(restoring['since']),
          },
    restoreOptions: options,
  };
}

function withSession<T>(all: BySession<T>, sessionId: string, value: T): BySession<T> {
  const next = new Map(all);
  next.set(sessionId, value);
  return next;
}

/** 一帧放进帧里写的那个会话：别的会话那格原样留着，不再被整份换掉。 */
export function applyFrame(state: RunState, record: Dict): RunState {
  const sessionId = textOf(record['sessionId']);
  return {
    determinacy: withSession(state.determinacy, sessionId, {
      sessionId,
      level: levelOf(record['determinacy']),
      summary: textOf(record['summary']),
    }),
    s19: withSession(state.s19, sessionId, dataOf(record)),
  };
}

/** 全局详略开关：只改折叠默认值，不改信息本身；默认「标准」。 */
export type DetailLevel = 'summary' | 'standard' | 'full';
export const DETAIL_LABELS: Readonly<Record<DetailLevel, string>> = {
  summary: '收起',
  standard: '出错展开',
  full: '展开',
};
/** 鼠标停上去看的说明：三个词本身说不清管的是什么（挑刺 2026-12-01 第 11 条）。 */
export const DETAIL_HINTS: Readonly<Record<DetailLevel, string>> = {
  summary: '成员干活的过程全部收起，只看结果',
  standard: '过程收起，没做成的那一步自动展开',
  full: '成员干活的每一步都展开',
};
export const DETAIL_ORDER: readonly DetailLevel[] = ['summary', 'standard', 'full'];
const detailStore = createStore<DetailLevel>(() => 'standard');

export function useDetail(): DetailLevel {
  return useStore(detailStore);
}

export function setDetail(level: DetailLevel): void {
  detailStore.setState(() => (DETAIL_ORDER.includes(level) ? level : 'standard'));
}

/** 装上：建仓库、接状态事件、向后端要一次快照，提供窄服务。卸下就丢掉。 */
export function startRenderRun(host: PluginHost): Disposer {
  const determinacy = createStore<BySession<DeterminacyData>>(() => EMPTY_RUN.determinacy);
  const s19 = createStore<BySession<S19Data>>(() => EMPTY_RUN.s19);
  current = { determinacy, s19, host };
  host.services.provide(DETERMINACY, { store: determinacy });
  const command = (op: string, payload: Record<string, unknown> = {}): Promise<unknown> =>
    host.backend.command({ op, payload });
  const send: RenderRunSend = {
    restore: async (target, mode) => {
      await command('restore', { ...target, mode });
    },
    restoreOptions: async (target) => {
      await command('restoreOptions', { ...target });
    },
  };
  const stopService = host.services.provide(RENDER_RUN_SEND, send);
  const stopEvents = host.events.on('render-run/state', (event) => {
    const state = event['state'];
    if (state === null || typeof state !== 'object') {
      return;
    }
    const next = applyFrame(
      { determinacy: determinacy.getState(), s19: s19.getState() },
      state as Dict,
    );
    // 仓库里存的是 Map：整份换，不按对象合并。
    determinacy.setState(next.determinacy, true);
    s19.setState(next.s19, true);
  });
  const refresh = (): void => {
    command('state').catch(() => undefined);
    // 还有退文件在等批准的会话再问一遍：后端重启过就以它回的为准，没重启就照旧挡住再点。
    for (const [sessionId, data] of s19.getState()) {
      if (data.restoring !== null) {
        command('state', { sessionId }).catch(() => undefined);
      }
    }
  };
  const stopConnection = host.connection.on((connected) => {
    if (connected) {
      refresh();
    }
  });
  refresh();
  return () => {
    stopEvents();
    stopConnection();
    stopService();
    if (current !== null && current.determinacy === determinacy) {
      current = null;
    }
  };
}
