/**
 * 辅助蜂群对话清理的前端状态：只留后端推来的对话列表，风、Antigravity、Marvis 之外的不进界面。
 */
import {
  createStore,
  useStore,
  type Dict,
  type Disposer,
  type PluginHost,
  type StoreApi,
  messageOf,
} from '@host';
import { isExecutionCli } from './summary';

export interface CleanupSession {
  readonly id: string;
  readonly cli: string;
  readonly status: string;
  readonly registeredAt: string;
  readonly lastModified: string;
  readonly size: string;
  readonly bytes: number;
  readonly reason: string;
}

/** 清掉的一条：只记哪家，结果那行按程序说能不能还原。 */
export interface CleanupDeleted {
  readonly id: string;
  readonly cli: string;
}

/** 选了却没清的一条：清理脚本按保护规则留下，原因只取第一句。 */
export interface CleanupKept {
  readonly id: string;
  readonly cli: string;
  readonly reason: string;
}

export interface CleanupState {
  readonly loading: boolean;
  readonly cleaning: boolean;
  /** 没做成的原因，组底红字照写；空串就是没出错。 */
  readonly error: string;
  readonly sessions: readonly CleanupSession[];
  readonly selected: readonly string[];
  readonly lastDeleted: readonly CleanupDeleted[];
  readonly lastKept: readonly CleanupKept[];
}

const EMPTY: CleanupState = {
  loading: false,
  cleaning: false,
  error: '',
  sessions: [],
  selected: [],
  lastDeleted: [],
  lastKept: [],
};

const EVENT = 'session-cleanup/state';

/** 事件字段只认字符串，别把对象 toString 成 [object Object] 露到界面上。 */
function asText(value: unknown, fallback = ''): string {
  return typeof value === 'string' ? value : fallback;
}

function reasonOf(error: unknown): string {
  return messageOf(error);
}

function readSessions(value: unknown): readonly CleanupSession[] {
  if (!Array.isArray(value)) return [];
  const rows: CleanupSession[] = [];
  for (const item of value) {
    if (typeof item !== 'object' || item === null) continue;
    const record = item as Dict;
    const id = asText(record['id']);
    const cli = asText(record['cli']);
    if (id === '' || !isExecutionCli(cli)) continue;
    rows.push({
      id,
      cli,
      status: asText(record['status']),
      registeredAt: asText(record['registeredAt']),
      lastModified: asText(record['lastModified']),
      size: asText(record['size']),
      bytes:
        typeof record['bytes'] === 'number' && Number.isFinite(record['bytes'])
          ? record['bytes']
          : 0,
      reason: asText(record['reason']),
    });
  }
  return rows;
}

/** 脚本的原因写给命令行看，界面只取第一句：「不到 7 天，留着续用」写成「不到 7 天」。 */
function readKept(value: unknown): readonly CleanupKept[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((item: unknown) => {
    if (typeof item !== 'object' || item === null) return [];
    const record = item as Dict;
    const id = asText(record['id']);
    const cli = asText(record['cli']);
    if (id === '' || !isExecutionCli(cli) || asText(record['action']) === 'delete') return [];
    const reason = asText(record['reason']).split('，')[0] ?? '';
    return [{ id, cli, reason: reason === '' ? '没说原因' : reason }];
  });
}

/** 真删那一遍回来的「清掉了」：只留三家的，临时目录里顺带清的东西不算帮手对话。 */
function readDeleted(value: unknown): readonly CleanupDeleted[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((item: unknown) => {
    if (typeof item !== 'object' || item === null) return [];
    const record = item as Dict;
    const id = asText(record['id']);
    const cli = asText(record['cli']);
    return id === '' || !isExecutionCli(cli) ? [] : [{ id, cli }];
  });
}

const EMPTY_STORE: StoreApi<CleanupState> = createStore<CleanupState>(() => EMPTY);
let storeRef: StoreApi<CleanupState> | null = null;
let hostRef: PluginHost | null = null;

export function useCleanup(): CleanupState {
  return useStore(storeRef ?? EMPTY_STORE);
}

function patch(next: Partial<CleanupState>): void {
  if (storeRef === null) return;
  storeRef.setState((state) => ({ ...state, ...next }));
}

async function refresh(): Promise<void> {
  if (hostRef === null) return;
  patch({ loading: true });
  try {
    await hostRef.backend.command({ op: 'list' });
  } catch (error) {
    patch({ loading: false, error: '没能读到帮手对话列表：' + reasonOf(error) + '。重启风再试' });
    hostRef.log.error('对话列表读不到', error);
  }
}

export function startSessionCleanup(host: PluginHost): Disposer {
  const store: StoreApi<CleanupState> = createStore<CleanupState>(() => EMPTY);
  storeRef = store;
  hostRef = host;

  const offEvent = host.events.on(EVENT, (event) => {
    const ok = event['ok'] === true;
    const op = asText(event['op']);
    if (!ok) {
      const prefix =
        op === 'list'
          ? '没能读到帮手对话列表：'
          : op === 'cleanAll'
            ? '没能清理帮手对话：'
            : '没能清理选中的帮手对话：';
      const next =
        op === 'list'
          ? '。重启风再试'
          : op === 'cleanAll'
            ? '。再点一次「全部清掉」试试'
            : '。再点一次「清理选中的」试试';
      patch({
        cleaning: false,
        loading: false,
        error: prefix + asText(event['message'], '原因不明') + next,
      });
      return;
    }
    if (op === 'list') {
      patch({
        loading: false,
        sessions: readSessions(event['sessions']),
        selected: [],
        error: '',
      });
      return;
    }
    // 先演示一遍不动界面，真删那一遍回来再出结果
    if (event['confirmed'] !== true) return;
    patch({
      cleaning: false,
      lastDeleted: readDeleted(event['deleted']),
      lastKept: readKept(event['sessions']),
      error: '',
    });
    void refresh();
  });

  const offConnection = host.connection.on((connected) => {
    if (connected) void refresh();
  });

  void refresh();

  return () => {
    offEvent();
    offConnection();
    storeRef = null;
    hostRef = null;
  };
}

/** 只挑风、Antigravity、Marvis 的编号，一次命令只发这些；Claude 的对话永远不进参数。 */
export function toggleSelected(id: string): void {
  if (storeRef === null) return;
  storeRef.setState((state) => ({
    ...state,
    selected: state.selected.includes(id)
      ? state.selected.filter((item) => item !== id)
      : [...state.selected, id],
  }));
}

export function setSelectedAll(selected: boolean): void {
  if (storeRef === null) return;
  storeRef.setState((state) => ({
    ...state,
    selected: selected ? state.sessions.map((row) => row.id) : [],
  }));
}

/** 后端一遍演示、一遍真删；点一次按钮就走完两步。 */
export async function cleanSelected(ids: readonly string[]): Promise<void> {
  if (hostRef === null || ids.length === 0) return;
  patch({ cleaning: true, error: '', lastDeleted: [], lastKept: [] });
  try {
    await hostRef.backend.command({ op: 'cleanSome', sessionIds: [...ids] });
    await hostRef.backend.command({ op: 'cleanSome', sessionIds: [...ids], confirm: true });
  } catch (error) {
    patch({
      cleaning: false,
      error: '没能清理选中的帮手对话：风的后台暂时没连上。稍后再点一次「清理选中的」试试',
    });
    hostRef.log.error('清理没发出去', error);
  }
}

/** 「全部清掉」：后端 cleanAll 先演示一遍、再带 confirm 真删，点一次按钮就走完两步，不弹确认框。 */
export async function cleanAll(): Promise<void> {
  if (hostRef === null) return;
  patch({ cleaning: true, error: '', lastDeleted: [], lastKept: [] });
  try {
    await hostRef.backend.command({ op: 'cleanAll' });
    await hostRef.backend.command({ op: 'cleanAll', confirm: true });
  } catch (error) {
    patch({
      cleaning: false,
      error: '没能清理帮手对话：风的后台暂时没连上。稍后再点一次「全部清掉」试试',
    });
    hostRef.log.error('全部清掉没发出去', error);
  }
}
