/**
 * 「Gemini 网页版」的前端状态：只留插件推来的连接状态，界面不轮询。
 * 插件在 gemini-bridge/state 上发 { op:'status', connection, problem, host, connectorLaunch,
 * extensionReady, bootstrapReady, connectorVersion, connectorNotice, keepChats }，连接或问题变了会主动再发一次。
 * 「用完删掉 Gemini 里的会话」开关存不上时，插件发 { requestId, op:'set-keep-chats', ok:false, error }。
 */
import {
  createStore,
  useStore,
  type Disposer,
  type PluginHost,
  type StoreApi,
  controlledFileCommand,
  serviceRef,
  messageOf,
} from '@host';
import { jsonConfig, launchOf, tomlConfig, type ConnectorLaunch } from './client-config';
import {
  applyFailure,
  applyStatusFrame,
  KEEP_CHATS_EMPTY,
  KEEP_CHATS_TIMEOUT_MS,
  startToggle,
  type KeepChatsState,
} from './keep-chats';
import { linkOf, type GeminiLink } from './link';
import { SIDE_ALERT_SERVICE, sideAlertOf, type SideAlertSource } from './side-alert';

export type { GeminiLink } from './link';

/** 哪个复制按钮刚复制好：扩展页地址、JSON 配置、TOML 配置各管各的「已复制」。 */
export type CopiedKind = '' | 'page' | 'json' | 'toml';

export interface ConnectionState extends KeepChatsState {
  readonly link: GeminiLink;
  /** 谁连着扩展：feng 是风自己，connector 是别的 AI 客户端带起的连接器，空串是不知道。 */
  readonly host: string;
  /** 给别的 AI 客户端的启动配置；老后端没带时是 null。 */
  readonly launch: ConnectorLaunch | null;
  /** 复制地址、复制配置、打开文件夹没做成的原因；空串就是没出错。 */
  readonly error: string;
  readonly copied: CopiedKind;
  /** 扩展文件夹里的扩展文件放好没有；老后端不报时是 null，当没问题。 */
  readonly extensionReady: boolean | null;
  /** 扩展文件夹里的配对信息在不在；不在时扩展装上了也连不上风。老后端不报时是 null。 */
  readonly bootstrapReady: boolean | null;
  /** 占着端口的是旧版连接器时为 true：它报的版本对不上风现在用的。 */
  readonly oldConnector: boolean;
  /** 连接器自报的版本，旧版连接器占着时写进提示；不知道时是空串。 */
  readonly connectorVersion: string;
  /** 点了「重新检查」、还在等后台回话：按钮写「检查中…」且点不动。 */
  readonly rechecking: boolean;
}

const EMPTY: ConnectionState = {
  link: 'checking',
  host: '',
  launch: null,
  error: '',
  copied: '',
  extensionReady: null,
  bootstrapReady: null,
  oldConnector: false,
  connectorVersion: '',
  rechecking: false,
  ...KEEP_CHATS_EMPTY,
};
const EVENT = 'gemini-bridge/state';
/** Chrome 的扩展程序页：网页打不开 chrome:// 地址，只能让人粘贴进地址栏。 */
export const EXTENSIONS_PAGE = 'chrome://extensions';

function asText(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

function asFlag(value: unknown): boolean | null {
  return typeof value === 'boolean' ? value : null;
}

const HAN = /[一-鿿]/u;
const PATHS = /'[^']*'|"[^"]*"|[A-Za-z]:\\\S*/gu;

/**
 * 原因换成人话：去掉引号里的和盘符开头的路径后还有中文的照写；「没能打开：英文报错」这种只换冒号
 * 后面那段；英文报错先认常见的，认不出就写「出了没认出来的错」，不往界面上贴原文。
 */
function plainReason(raw: unknown, empty = '原因不明'): string {
  const text = messageOf(raw)
    .trim()
    .replace(/[。.！!？?；;，,]+$/u, '');
  if (text === '') return empty;
  const cut = text.indexOf('：');
  if (cut > 0 && HAN.test(text.slice(0, cut).replace(PATHS, ''))) {
    // 冒号前的人话留着，只换后面那段；「（原因：…）」收尾的右括号也留着。
    const tail = text.slice(cut + 1);
    const close = /[）)」]*$/u.exec(tail)?.[0] ?? '';
    return text.slice(0, cut + 1) + plainReason(tail.slice(0, tail.length - close.length)) + close;
  }
  const bare = text.replace(PATHS, '').trim();
  if (HAN.test(bare)) return text;
  const plain = messageOf(bare);
  return HAN.test(plain) ? plain : '出了没认出来的错';
}

/** 没打开扩展文件夹的那句：原因里已经说了怎么办就不再补，没说就请人再点一次那个按钮。 */
export function folderFailureText(raw: unknown): string {
  const reason = plainReason(raw);
  return /再试|稍后|重启|再点/u.test(reason)
    ? `没打开扩展文件夹：${reason}`
    : `没打开扩展文件夹：${reason}。再点一次「打开扩展文件夹」试试`;
}

const EMPTY_STORE: StoreApi<ConnectionState> = createStore<ConnectionState>(() => EMPTY);
let storeRef: StoreApi<ConnectionState> | null = null;
let hostRef: PluginHost | null = null;
let copiedTimer: ReturnType<typeof setTimeout> | null = null;
let keepTimer: ReturnType<typeof setTimeout> | null = null;
let keepSeq = 0;

export function useConnection(): ConnectionState {
  return useStore(storeRef ?? EMPTY_STORE);
}

function patch(next: Partial<ConnectionState>): void {
  if (storeRef === null) return;
  storeRef.setState((state) => ({ ...state, ...next }));
}

/** 问一次插件现在连没连上；扩展断了会自己重连，这里只是重新看一眼。 */
export async function recheck(): Promise<void> {
  if (hostRef === null || storeRef?.getState().rechecking === true) return;
  patch({ rechecking: true });
  try {
    await hostRef.backend.command({ op: 'status' });
  } catch (error) {
    hostRef.log.error('Gemini 连接状态读不到', error);
  } finally {
    // 查完结果就在状态卡里换（状态事件推过来），按钮回到「重新检查」。
    patch({ rechecking: false });
  }
}

/** 写进剪贴板，成了让那个按钮显示「已复制」3 秒；没成把原因和手动的办法交给调用方。 */
async function copyText(
  text: string,
  kind: Exclude<CopiedKind, ''>,
  fallback: string,
): Promise<void> {
  try {
    await navigator.clipboard.writeText(text);
    patch({ copied: kind, error: '' });
    if (copiedTimer !== null) clearTimeout(copiedTimer);
    copiedTimer = setTimeout(() => patch({ copied: '' }), 3000);
  } catch (error) {
    patch({ error: `没能复制：${plainReason(error)}。${fallback}` });
  }
}

export async function copyExtensionsPage(): Promise<void> {
  await copyText(EXTENSIONS_PAGE, 'page', `可以在地址栏手动输入 ${EXTENSIONS_PAGE}`);
}

/** 复制给别的 AI 客户端的配置：json 给 Claude Code、Antigravity 这类，toml 给 Codex。 */
export async function copyClientConfig(kind: 'json' | 'toml'): Promise<void> {
  const launch = storeRef?.getState().launch ?? null;
  if (launch === null) return;
  const text = kind === 'json' ? jsonConfig(launch) : tomlConfig(launch);
  await copyText(text, kind, '可以选中上面框里的内容手动复制');
}

export async function openExtensionFolder(): Promise<void> {
  try {
    const result = await controlledFileCommand('Gemini扩展', 'folder', 'open');
    if (!result.ok) hostRef?.log.error('扩展文件夹没打开', result.reason);
    patch({ error: result.ok ? '' : folderFailureText(result.reason ?? '') });
  } catch (error) {
    hostRef?.log.error('扩展文件夹没打开', error);
    patch({ error: folderFailureText(error) });
  }
}

/** 存不上、等不到回话时把开关翻回去。 */
function failKeepChats(requestId: string, error: unknown): void {
  if (storeRef === null) return;
  storeRef.setState((state) => ({ ...state, ...applyFailure(state, requestId, error) }));
}

/** 翻「用完删掉 Gemini 里的会话」：先按新值显示并标切换中，等插件回状态帧或失败回执。 */
export function setKeepChats(deleteAfterUse: boolean): void {
  if (storeRef === null || hostRef === null) return;
  keepSeq += 1;
  const requestId = `keep-chats-${Date.now()}-${keepSeq}`;
  const before = storeRef.getState();
  const next = startToggle(before, deleteAfterUse, requestId);
  if (next === before) return;
  storeRef.setState((state) => ({ ...state, ...next }));
  if (keepTimer !== null) clearTimeout(keepTimer);
  keepTimer = setTimeout(() => {
    keepTimer = null;
    failKeepChats(requestId, '没存上：风一直没回话，稍后再点一次');
  }, KEEP_CHATS_TIMEOUT_MS);
  hostRef.backend
    .command({ op: 'set-keep-chats', keepChats: !deleteAfterUse, requestId })
    .catch((error: unknown) => {
      hostRef?.log.error('「用完删掉 Gemini 里的会话」没存上', error);
      failKeepChats(requestId, plainReason(error));
    });
}

export function startConnection(host: PluginHost): Disposer {
  storeRef = createStore<ConnectionState>(() => EMPTY);
  hostRef = host;
  const offEvent = host.events.on(EVENT, (event) => {
    const inner = event['state'];
    const state =
      typeof inner === 'object' && inner !== null ? (inner as Record<string, unknown>) : event;
    if (asText(state['op']) === 'set-keep-chats' && state['ok'] === false) {
      if (keepTimer !== null) clearTimeout(keepTimer);
      keepTimer = null;
      failKeepChats(asText(state['requestId']), state['error']);
      return;
    }
    if (asText(state['op']) !== 'status' || state['ok'] !== true) return;
    const current = storeRef?.getState();
    if (
      current !== undefined &&
      current.keepPending !== '' &&
      state['requestId'] === current.keepPending
    ) {
      if (keepTimer !== null) clearTimeout(keepTimer);
      keepTimer = null;
    }
    patch({
      ...(current === undefined ? {} : applyStatusFrame(current, state)),
      link: linkOf(asText(state['connection']), asText(state['problem'])),
      host: asText(state['host']),
      launch: launchOf(state['connectorLaunch']),
      extensionReady: asFlag(state['extensionReady']),
      bootstrapReady: asFlag(state['bootstrapReady']),
      // 后台只在旧版连接器占着端口时写 connectorNotice，有字就是旧连接器。
      oldConnector: asText(state['connectorNotice']) !== '',
      connectorVersion: asText(state['connectorVersion']),
    });
  });
  const offConnection = host.connection.on((connected) => {
    if (connected) void recheck();
  });
  // 左栏入口上的警示小点：连接出问题时外壳在「Gemini 网页版」入口右边点一个点。
  const store = storeRef;
  const alertSource: SideAlertSource = {
    getAlert: () => sideAlertOf(store.getState()),
    subscribe: (listener) => store.subscribe(listener),
  };
  const offAlert = host.services.provide(
    serviceRef<SideAlertSource>(SIDE_ALERT_SERVICE),
    alertSource,
  );
  void recheck();
  return () => {
    offEvent();
    offConnection();
    offAlert();
    if (copiedTimer !== null) clearTimeout(copiedTimer);
    copiedTimer = null;
    if (keepTimer !== null) clearTimeout(keepTimer);
    keepTimer = null;
    storeRef = null;
    hostRef = null;
  };
}
