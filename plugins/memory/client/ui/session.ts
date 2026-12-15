import { useEffect, useState, useSyncExternalStore } from 'react';
import { MEMORY_MAGPIE_OFF_CODE, parseMemoryStateEvent } from '@feng/contracts';
import { messageOf } from '@host';
import type {
  MemoryAutoRecordStatus,
  MemoryClientStatus,
  MemoryHealthReport,
  MemoryMagpieCandidate,
  MemoryRemoteSyncResult,
  MemorySessionReview,
  MemorySyncResult,
} from './model';

/**
 * 记忆页「检查」「同步」两块要的状态：规则体检、对话复查、Magpie 建议、同步到哪些客户端、同步结果和远程仓库。
 * 便签和文档的读写在记忆页自己，不经这里。
 */
export interface MemoryUiState {
  readonly healthLoading: boolean;
  readonly health: MemoryHealthReport | null;
  readonly reviewLoading: boolean;
  readonly review: MemorySessionReview | null;
  /** 自动记录要求的状态，「检查」展开时读一次；还没读到为 null。 */
  readonly autoRecord: MemoryAutoRecordStatus | null;
  readonly magpieLoading: boolean;
  readonly magpie: readonly MemoryMagpieCandidate[] | null;
  /** 设置里没开「接入 Magpie 记忆」：插件不读，界面提示去开。 */
  readonly magpieOff: boolean;
  readonly clients: readonly MemoryClientStatus[];
  readonly sync: MemorySyncResult | null;
  readonly remoteSync: MemoryRemoteSyncResult | null;
  readonly remoteLoading: boolean;
  readonly remoteUrl: string;
  readonly remoteAuto: boolean;
  readonly remoteError: string;
  /** 检查、同步这几样没做成时的原因。 */
  readonly actionError: string;
  readonly notice: string;
}

const EMPTY: MemoryUiState = {
  healthLoading: false,
  health: null,
  reviewLoading: false,
  review: null,
  autoRecord: null,
  magpieLoading: false,
  magpie: null,
  magpieOff: false,
  clients: [],
  sync: null,
  remoteSync: null,
  remoteLoading: false,
  remoteUrl: '',
  remoteAuto: false,
  remoteError: '',
  actionError: '',
  notice: '',
};

/** 这几种回包才归「检查」「同步」管；便签和文档的回包由记忆页按请求编号自己收。 */
const TOOL_OPS: ReadonlySet<string> = new Set([
  'health',
  'reviewSessions',
  'magpieCandidates',
  'clients',
  'remoteSync',
  'ignoreRepeatedConclusion',
]);

/** 这几种回包出错时说清是哪件事没做成（报错一律「没能…：原因」）。 */
const TOOL_OP_TEXT: Readonly<Partial<Record<string, string>>> = {
  health: '做规则体检',
  reviewSessions: '复查对话',
  magpieCandidates: '读 Magpie 建议',
  clients: '读各 AI 应用的同步状态',
  remoteSync: '上传到远程仓库',
  ignoreRepeatedConclusion: '忽略这条建议',
};

type Dict = Record<string, unknown>;

export interface MemoryBridge {
  readonly command: (payload: Record<string, unknown>) => Promise<unknown>;
  readonly subscribe: (listener: (event: Dict) => void) => () => void;
  readonly getSettings: () => Promise<{ readonly values: Readonly<Record<string, unknown>> }>;
  readonly patchSettings: (values: Record<string, unknown>) => Promise<unknown>;
}

export interface LocalStore {
  readonly getState: () => MemoryUiState;
  readonly setState: (update: (state: MemoryUiState) => MemoryUiState) => void;
  readonly subscribe: (listener: () => void) => () => void;
}

/** 单测也直接用：建一份不经 React 的状态仓。 */
export function createLocalStore(): LocalStore {
  let state = EMPTY;
  const listeners = new Set<() => void>();
  return {
    getState: () => state,
    setState: (update) => {
      state = update(state);
      for (const listener of listeners) listener();
    },
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}

let storeRef: LocalStore | null = null;
let bridgeRef: MemoryBridge | null = null;

export function useMemory(bridge: MemoryBridge): MemoryUiState {
  const [store] = useState(createLocalStore);
  useEffect(() => startMemory(store, bridge), [store, bridge]);
  return useSyncExternalStore(store.subscribe, store.getState, store.getState);
}

function patch(next: Partial<MemoryUiState>): void {
  storeRef?.setState((state) => ({ ...state, ...next }));
}

function reasonOf(error: unknown): string {
  return messageOf(error);
}

async function command(payload: Record<string, unknown>): Promise<void> {
  if (bridgeRef === null) return;
  try {
    await bridgeRef.command(payload);
  } catch (error) {
    patch({
      healthLoading: false,
      reviewLoading: false,
      magpieLoading: false,
      remoteLoading: false,
      actionError: `没能发给「记忆管理」：${reasonOf(error)}。稍后再试`,
    });
  }
}

export function refreshHealth(): void {
  patch({ healthLoading: true, actionError: '' });
  void command({ op: 'health' });
}

export function refreshSessions(): void {
  patch({ reviewLoading: true, actionError: '' });
  void command({ op: 'reviewSessions' });
}

/** 界面上已经点过忽略的建议：后端重扫慢一拍时再送回来也不再显示，直到页面重开。 */
const ignoredSuggestionIds = new Set<string>();

/** 忽略一条建议后先在界面上拿掉：后端写忽略记录、重扫都要时间，别让那条字还挂着。 */
export function dropSuggestion(id: string): void {
  ignoredSuggestionIds.add(id);
  storeRef?.setState((state) =>
    state.review === null
      ? state
      : {
          ...state,
          review: {
            ...state.review,
            suggestions: state.review.suggestions.filter((suggestion) => suggestion.id !== id),
          },
        },
  );
}

/** 「检查」展开时读自动记录的状态（频率、是否在跑、上次结果）。 */
export function refreshAutoRecord(): void {
  void command({ op: 'autoRecord' });
}

export function refreshClients(): void {
  void command({ op: 'clients' });
}

export function refreshMagpie(): void {
  patch({ magpieLoading: true, actionError: '' });
  void command({ op: 'magpieCandidates' });
}

/** 远程地址和自动推开关都存设置；打开时读一次，用作输入框初值。 */
function refreshRemoteSettings(): void {
  if (bridgeRef === null) return;
  void bridgeRef
    .getSettings()
    .then((view) => {
      const values = view.values;
      patch({
        remoteUrl:
          typeof values['memory.gitRemoteUrl'] === 'string' ? values['memory.gitRemoteUrl'] : '',
        remoteAuto: values['memory.gitAutoPush'] === true,
      });
    })
    .catch(() => {
      // 设置暂时读不到就留空；仍可在设置页改，别的功能不受影响。
    });
}

export function setRemoteDraft(url: string, auto: boolean): void {
  patch({ remoteUrl: url, remoteAuto: auto, remoteError: '' });
}

const REMOTE_URL_KEY = 'memory.gitRemoteUrl';

/**
 * 地址被设置拒收时写在地址框下的那句；没被拒回空串。
 * 设置回包里拒收的那几项不带键名：看地址这一项有没有落进 applied，没落进又有拒收就算被拒。
 * 原因按地址本身说：带账号密码、带空格各一句，别的照设置给的原因写。
 */
export function remoteRejectReason(url: string, result: unknown): string {
  if (result === null || typeof result !== 'object') return '';
  const record = result as Record<string, unknown>;
  const rejected = Array.isArray(record['rejected']) ? (record['rejected'] as unknown[]) : [];
  const applied = Array.isArray(record['applied']) ? (record['applied'] as unknown[]) : null;
  if (rejected.length === 0 || applied?.includes(REMOTE_URL_KEY) === true) return '';
  if (/^[A-Za-z][A-Za-z0-9+.-]*:\/\/[^/]*@/u.test(url)) {
    return '地址里不要放账号密码，登录交给 Git 自己的凭据管理';
  }
  if (/\s/u.test(url)) return '地址里不能有空格';
  const first = rejected[0] as Record<string, unknown> | undefined;
  const message = typeof first?.['message'] === 'string' ? first['message'].trim() : '';
  return message === '' ? '这个地址设置不收，换一个再试' : `这个地址设置不收：${message}`;
}

/** 存地址和自动推开关；地址被拒时回原因，存成了回空串。 */
function saveRemoteValues(): Promise<string> {
  const state = storeRef?.getState();
  if (state === undefined || bridgeRef === null) return Promise.resolve('');
  const url = state.remoteUrl.trim();
  return bridgeRef
    .patchSettings({ [REMOTE_URL_KEY]: url, 'memory.gitAutoPush': state.remoteAuto })
    .then((result) => remoteRejectReason(url, result));
}

/** 只存设置，不上传；上传按钮会把当前输入一并存好再推。地址被拒就不说已保存，原因写在地址框下。 */
export function saveRemoteSettings(): void {
  patch({ remoteLoading: true, remoteError: '' });
  void saveRemoteValues()
    .then((rejected) =>
      patch(
        rejected === ''
          ? { remoteLoading: false, notice: '远程同步设置已保存' }
          : { remoteLoading: false, remoteError: rejected },
      ),
    )
    .catch((error) =>
      patch({ remoteLoading: false, remoteError: `没能保存远程同步设置：${reasonOf(error)}` }),
    );
}

/** 手动上传：先存当前地址与开关，再跑一次远程同步；地址被拒就不上传，原因写在地址框下。 */
export function pushRemoteNow(): void {
  if (storeRef?.getState() === undefined || bridgeRef === null) return;
  patch({ remoteLoading: true, remoteError: '', remoteSync: null });
  void saveRemoteValues()
    .then((rejected) => {
      if (rejected !== '') {
        patch({ remoteLoading: false, remoteError: rejected });
        return;
      }
      return command({ op: 'remoteSync' });
    })
    .catch((error) =>
      patch({
        remoteLoading: false,
        remoteError: `没能保存远程同步设置，这次没上传：${reasonOf(error)}`,
      }),
    );
}

function receive(event: Dict): void {
  const parsed = parseMemoryStateEvent(event);
  if (parsed === null) return;
  const state = parsed.state;
  const before = storeRef?.getState() ?? EMPTY;
  const magpieOff = state.op === 'magpieCandidates' && state.code === MEMORY_MAGPIE_OFF_CODE;
  const review =
    state.review === undefined
      ? undefined
      : {
          ...state.review,
          suggestions: state.review.suggestions.filter(
            (suggestion) => !ignoredSuggestionIds.has(suggestion.id),
          ),
        };
  patch({
    healthLoading: state.op === 'health' ? false : before.healthLoading,
    reviewLoading: state.op === 'reviewSessions' ? false : before.reviewLoading,
    magpieLoading: state.op === 'magpieCandidates' ? false : before.magpieLoading,
    remoteLoading: state.op === 'remoteSync' ? false : before.remoteLoading,
    ...(state.health === undefined ? {} : { health: state.health }),
    ...(state.autoRecord === undefined ? {} : { autoRecord: state.autoRecord }),
    ...(review === undefined ? {} : { review }),
    ...(state.magpie === undefined ? {} : { magpie: state.magpie }),
    ...(state.op === 'magpieCandidates' ? { magpieOff } : {}),
    ...(magpieOff ? { magpie: null } : {}),
    ...(state.clients === undefined ? {} : { clients: state.clients }),
    ...(state.sync === undefined ? {} : { sync: state.sync }),
    ...(state.remoteSync === undefined ? {} : { remoteSync: state.remoteSync }),
    remoteError:
      state.op === 'remoteSync' && state.remoteSync !== undefined ? '' : before.remoteError,
    actionError:
      state.code !== undefined && !magpieOff && TOOL_OPS.has(state.op)
        ? `没能${TOOL_OP_TEXT[state.op] ?? '办成这件事'}：${state.error ?? '没收到原因'}。再试一次`
        : before.actionError,
  });
}

/** 接上状态仓和记忆插件；返回收尾函数。单测也直接用。 */
export function startMemory(store: LocalStore, bridge: MemoryBridge): () => void {
  storeRef = store;
  bridgeRef = bridge;
  const offEvent = bridge.subscribe((event) => {
    if (event['type'] === 'memory/state' && event['pluginId'] === 'memory') receive(event);
  });
  refreshClients();
  refreshRemoteSettings();
  return () => {
    offEvent();
    if (storeRef === store) storeRef = null;
    if (bridgeRef === bridge) bridgeRef = null;
  };
}
