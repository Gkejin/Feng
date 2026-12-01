/**
 * 执行条插件的后端状态：确定性标记、详略开关和 S19 的还原。排队等发归群服务。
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

export const DETERMINACY = serviceRef<{ readonly store: StoreApi<DeterminacyData> }>(
  'render-run.determinacy',
);

export interface RestoreItem {
  readonly id: string;
  readonly mode: string;
  readonly round: number;
}
export interface RestoreMenuEntry {
  readonly checkpointId: string;
  readonly mode: string;
  readonly label: string;
  readonly round: number;
}
export interface S19Data {
  readonly restoreMenu: readonly RestoreMenuEntry[];
  readonly restores: readonly RestoreItem[];
  readonly checkpoints: readonly { readonly id: string; readonly round: number }[];
}

export const EMPTY_S19: S19Data = {
  restoreMenu: [],
  restores: [],
  checkpoints: [],
};

interface Session {
  readonly determinacy: StoreApi<DeterminacyData>;
  readonly s19: StoreApi<S19Data>;
  readonly host: PluginHost;
}

let current: Session | null = null;

function live(): Session {
  if (current === null) {
    throw new Error('执行条插件还没装上');
  }
  return current;
}

export function useDeterminacy(): DeterminacyData {
  return useStore(live().determinacy);
}

export function useS19(): S19Data {
  return useStore(live().s19);
}

function levelOf(value: unknown): Determinacy {
  return value === 'certain' || value === 'likely' || value === 'uncertain' ? value : '';
}

function dataOf(state: Dict): S19Data {
  const restores = Array.isArray(state['restores']) ? (state['restores'] as Dict[]) : [];
  return {
    restoreMenu: Array.isArray(state['restoreMenu'])
      ? (state['restoreMenu'] as Dict[]).map((entry) => ({
          checkpointId: typeof entry['checkpointId'] === 'string' ? entry['checkpointId'] : '',
          mode: typeof entry['mode'] === 'string' ? entry['mode'] : '',
          label: typeof entry['label'] === 'string' ? entry['label'] : '',
          round: typeof entry['round'] === 'number' ? entry['round'] : 0,
        }))
      : [],
    restores: restores.map((entry) => ({
      id: typeof entry['id'] === 'string' ? entry['id'] : '',
      mode: typeof entry['mode'] === 'string' ? entry['mode'] : '',
      round: typeof entry['round'] === 'number' ? entry['round'] : 0,
    })),
    checkpoints: Array.isArray(state['checkpoints'])
      ? (state['checkpoints'] as Dict[]).map((entry) => ({
          id: typeof entry['id'] === 'string' ? entry['id'] : '',
          round: typeof entry['round'] === 'number' ? entry['round'] : 0,
        }))
      : [],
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
  const determinacy = createStore<DeterminacyData>(() => EMPTY_DETERMINACY);
  const s19 = createStore<S19Data>(() => EMPTY_S19);
  current = { determinacy, s19, host };
  host.services.provide(DETERMINACY, { store: determinacy });
  const command = (op: string, payload: Record<string, unknown> = {}): Promise<unknown> =>
    host.backend.command({ op, payload });
  const sessionId = (): string => determinacy.getState().sessionId;
  const send: RenderRunSend = {
    restore: async (id, mode) => {
      await command('restore', { sessionId: sessionId(), id, mode });
    },
  };
  const stopService = host.services.provide(RENDER_RUN_SEND, send);
  const stopEvents = host.events.on('render-run/state', (event) => {
    const state = event['state'];
    if (state === null || typeof state !== 'object') {
      return;
    }
    const record = state as Dict;
    determinacy.setState({
      sessionId: typeof record['sessionId'] === 'string' ? record['sessionId'] : '',
      level: levelOf(record['determinacy']),
      summary: typeof record['summary'] === 'string' ? record['summary'] : '',
    });
    s19.setState(dataOf(record));
  });
  const refresh = (): void => {
    command('state').catch(() => undefined);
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
