/**
 * 「连接你的 Gemini」的前端状态：只留插件推来的连接状态，界面不轮询。
 * 插件在 gemini-bridge/state 上发 { op:'status', connection, problem }，连接或问题变了会主动再发一次。
 */
import {
  createStore,
  useStore,
  type Disposer,
  type PluginHost,
  type StoreApi,
  controlledFileCommand,
  messageOf,
} from '@host';

/** 五种状态各对应设置页一句状态文字；checking 是还没收到插件回话。 */
export type GeminiLink =
  'checking' | 'never' | 'disconnected' | 'connected' | 'not-logged-in' | 'page-error';

export interface ConnectionState {
  readonly link: GeminiLink;
  /** 复制地址、打开文件夹没做成的原因；空串就是没出错。 */
  readonly error: string;
  /** 刚复制好地址时给一句提示。 */
  readonly copied: boolean;
}

const EMPTY: ConnectionState = { link: 'checking', error: '', copied: false };
const EVENT = 'gemini-bridge/state';
/** Chrome 的扩展程序页：网页打不开 chrome:// 地址，只能让人粘贴进地址栏。 */
export const EXTENSIONS_PAGE = 'chrome://extensions';

function asText(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

/** 有问题先报问题（没登录、页面出错），没问题再按连没连上分。 */
export function linkOf(connection: string, problem: string): GeminiLink {
  if (problem === 'not-logged-in') return 'not-logged-in';
  if (problem === 'page-error') return 'page-error';
  if (connection === 'connected') return 'connected';
  if (connection === 'disconnected') return 'disconnected';
  return 'never';
}

const EMPTY_STORE: StoreApi<ConnectionState> = createStore<ConnectionState>(() => EMPTY);
let storeRef: StoreApi<ConnectionState> | null = null;
let hostRef: PluginHost | null = null;
let copiedTimer: ReturnType<typeof setTimeout> | null = null;

export function useConnection(): ConnectionState {
  return useStore(storeRef ?? EMPTY_STORE);
}

function patch(next: Partial<ConnectionState>): void {
  if (storeRef === null) return;
  storeRef.setState((state) => ({ ...state, ...next }));
}

/** 问一次插件现在连没连上；扩展断了会自己重连，这里只是重新看一眼。 */
export async function recheck(): Promise<void> {
  if (hostRef === null) return;
  try {
    await hostRef.backend.command({ op: 'status' });
  } catch (error) {
    hostRef.log.error('Gemini 连接状态读不到', error);
  }
}

export async function copyExtensionsPage(): Promise<void> {
  try {
    await navigator.clipboard.writeText(EXTENSIONS_PAGE);
    patch({ copied: true, error: '' });
    if (copiedTimer !== null) clearTimeout(copiedTimer);
    copiedTimer = setTimeout(() => patch({ copied: false }), 3000);
  } catch (error) {
    patch({ error: `没复制上：${messageOf(error)}。可以在地址栏手动输入 ${EXTENSIONS_PAGE}` });
  }
}

export async function openExtensionFolder(): Promise<void> {
  try {
    const result = await controlledFileCommand('Gemini扩展', 'folder', 'open');
    patch({ error: result.ok ? '' : `没打开扩展文件夹：${result.reason ?? '原因不明'}` });
  } catch (error) {
    patch({ error: `没打开扩展文件夹：${messageOf(error)}` });
  }
}

export function startConnection(host: PluginHost): Disposer {
  storeRef = createStore<ConnectionState>(() => EMPTY);
  hostRef = host;
  const offEvent = host.events.on(EVENT, (event) => {
    const inner = event['state'];
    const state =
      typeof inner === 'object' && inner !== null ? (inner as Record<string, unknown>) : event;
    if (asText(state['op']) !== 'status' || state['ok'] !== true) return;
    patch({ link: linkOf(asText(state['connection']), asText(state['problem'])) });
  });
  const offConnection = host.connection.on((connected) => {
    if (connected) void recheck();
  });
  void recheck();
  return () => {
    offEvent();
    offConnection();
    if (copiedTimer !== null) clearTimeout(copiedTimer);
    copiedTimer = null;
    storeRef = null;
    hostRef = null;
  };
}
