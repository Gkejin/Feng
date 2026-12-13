/**
 * S26 预览窗格的数据层：整台应用只有一个窗格、一个原生视图，换内容只换源。
 * 真源在主进程（preview:state-changed 推过来），这里只存镜像、最近看过的十个和当前来源。
 * 打开预览同时让群后端记一笔（groups 的 preview 命令记实例和来源），界面自己不另记实例。
 */
import { parseLocalAppUrl, previewAddressProblem, typedPreviewAddress } from '@feng/contracts';
import { createStore, useStore, type StoreApi } from '../../host/kit/store';
import { messageOf } from '../../host/kit/format';

export type PreviewKind = 'html' | 'image' | 'pdf' | 'app';

/** 网页、PDF、图片与主进程 preview-scheme 的类型表一致；本机应用从地址入口进。 */
const PREVIEW_KINDS: Readonly<Record<string, PreviewKind>> = {
  html: 'html',
  htm: 'html',
  pdf: 'pdf',
  png: 'image',
  jpg: 'image',
  jpeg: 'image',
  gif: 'image',
  webp: 'image',
  svg: 'image',
};

export interface PreviewSource {
  readonly path: string;
  readonly name: string;
  readonly kind: PreviewKind;
}

export interface PreviewFailureView {
  readonly reason:
    'missing' | 'unsupported' | 'load-failed' | 'invalid-address' | 'external-address';
  readonly title: string;
  readonly message: string;
  readonly filePath: string;
}

export type PreviewStatus = 'idle' | 'loading' | 'ready' | 'failed';

export interface PreviewState {
  readonly open: boolean;
  readonly status: PreviewStatus;
  readonly source: PreviewSource | null;
  readonly failure: PreviewFailureView | null;
  readonly url: string;
  /** 原生视图是不是正显示：失败、加载中、被快照顶掉时都是 false。 */
  readonly visible: boolean;
  readonly recents: readonly PreviewSource[];
}

const EMPTY: PreviewState = {
  open: false,
  status: 'idle',
  source: null,
  failure: null,
  url: '',
  visible: false,
  recents: [],
};

const store: StoreApi<PreviewState> = createStore<PreviewState>(() => EMPTY);

/** 最近看过的留十个，同一个来源只留最近一次（换回来不下移新条目）。 */
export const RECENTS_LIMIT = 10;

export function extensionOf(filePath: string): string {
  const trimmed = filePath.trim().replace(/\\/g, '/');
  const index = trimmed.lastIndexOf('.');
  const slash = trimmed.lastIndexOf('/');
  return index > slash ? trimmed.slice(index + 1).toLowerCase() : '';
}

export function previewKindOf(filePath: string): PreviewKind | null {
  if (typeof filePath !== 'string' || filePath.trim() === '') {
    return null;
  }
  return PREVIEW_KINDS[extensionOf(filePath)] ?? null;
}

/** 名字取文件名，路径原样交给悬停提示；两处都只做展示，不改来源。 */
export function previewNameOf(filePath: string): string {
  const trimmed = filePath.trim().replace(/\\/g, '/');
  const index = trimmed.lastIndexOf('/');
  return index >= 0 ? trimmed.slice(index + 1) : trimmed;
}

/** 中间省略：头尾留着，中间换省略号，窄档也看得清是哪个文件。 */
export function middleEllipsis(value: string, limit = 48): string {
  if (value.length <= limit) {
    return value;
  }
  const head = Math.ceil((limit - 1) / 2);
  const tail = Math.floor((limit - 1) / 2);
  return value.slice(0, head) + '…' + value.slice(value.length - tail);
}

/** 路径与原因行中间省略：尾段保住整个文件名，不把名字或数字拆到两行。 */
export function middleEllipsisKeepTail(value: string, limit = 48): string {
  if (value.length <= limit) {
    return value;
  }
  const split = Math.max(value.lastIndexOf('/'), value.lastIndexOf('\\'));
  const tail = split >= 0 ? value.slice(split + 1) : value;
  if (tail.length === 0 || tail.length >= limit - 1) {
    return '…' + value.slice(-(limit - 1));
  }
  return value.slice(0, limit - tail.length - 1) + '…' + tail;
}

/** 界面不自己记实例：来源交给群后端记，这里只记住最后一个报过的，免得刷新重复记。 */
let lastRecorded = '';

function recordSource(source: PreviewSource): void {
  const api = bridge();
  if (api === null) {
    return;
  }
  lastRecorded = source.path;
  void api
    .groupsCommand({ op: 'preview', type: source.kind, name: source.name, reference: source.path })
    .catch(() => undefined);
}

function withRecent(
  recents: readonly PreviewSource[],
  source: PreviewSource | null,
): readonly PreviewSource[] {
  if (source === null) {
    return recents;
  }
  const rest = recents.filter((entry) => entry.path !== source.path);
  return [source, ...rest].slice(0, RECENTS_LIMIT);
}

/** 主进程推来的状态就是唯一真源：界面照抄，顺手把最近看过的排好。 */
export function applyPreviewState(view: Record<string, unknown>): void {
  const status = view['status'];
  if (status !== 'idle' && status !== 'loading' && status !== 'ready' && status !== 'failed') {
    return;
  }
  const rawSource = view['source'];
  let source: PreviewSource | null = null;
  if (typeof rawSource === 'object' && rawSource !== null) {
    const record = rawSource as Record<string, unknown>;
    const path = typeof record['path'] === 'string' ? record['path'] : '';
    const name = typeof record['name'] === 'string' ? record['name'] : '';
    const rawKind = record['kind'];
    const kind: PreviewKind =
      rawKind === 'image' || rawKind === 'pdf' || rawKind === 'app' ? rawKind : 'html';
    source = path === '' ? null : { path, name: name === '' ? previewNameOf(path) : name, kind };
  }
  const rawFailure = view['failure'];
  let failure: PreviewFailureView | null = null;
  if (typeof rawFailure === 'object' && rawFailure !== null) {
    const record = rawFailure as Record<string, unknown>;
    const reason = record['reason'];
    failure = {
      reason:
        reason === 'missing' ||
        reason === 'unsupported' ||
        reason === 'load-failed' ||
        reason === 'invalid-address' ||
        reason === 'external-address'
          ? reason
          : 'load-failed',
      title: typeof record['title'] === 'string' ? record['title'] : '打不开这个文件',
      message: typeof record['message'] === 'string' ? record['message'] : '',
      filePath: typeof record['filePath'] === 'string' ? record['filePath'] : '',
    };
  }
  const current = store.getState();
  store.setState({
    open: status !== 'idle',
    status,
    source,
    failure,
    url: typeof view['url'] === 'string' ? view['url'] : '',
    visible: view['visible'] === true,
    recents: withRecent(current.recents, source),
  });
  // 每换一个新来源让群后端记一笔（它记实例和来源）；刷新同一个来源不重复记。
  if (status === 'loading' && source !== null && source.path !== lastRecorded) {
    recordSource(source);
  }
}

/** 只用到这几个方法：写成窄接口，插件工程只引 @host 时也解析得出类型。 */
interface PreviewApi {
  previewReveal(payload: { path: string }): Promise<boolean>;
  previewOpen(payload: { path: string } | { url: string }): Promise<PreviewStateViewLike>;
  previewRefresh(): Promise<PreviewStateViewLike>;
  previewHide(): Promise<PreviewStateViewLike>;
  previewSetBounds(payload: {
    x: number;
    y: number;
    width: number;
    height: number;
    visible: boolean;
  }): Promise<PreviewStateViewLike>;
  previewSnapshot(): Promise<string>;
  previewOpenExternal(payload: { path: string } | { url: string }): Promise<boolean>;
  onPreviewState(callback: (view: PreviewStateViewLike) => void): () => void;
  groupsCommand(payload: Record<string, unknown>): Promise<unknown>;
}

interface PreviewStateViewLike extends Record<string, unknown> {
  readonly status: PreviewStatus;
  readonly visible: boolean;
  readonly url: string;
}

function bridge(): PreviewApi | null {
  if (typeof window === 'undefined') {
    return null;
  }
  const api = (window as unknown as { fengApp?: PreviewApi }).fengApp;
  return api ?? null;
}

/** 本机应用地址：和主进程同一个判断（contracts），成员链接与命令面板填地址都走它。 */
export function localAppUrlOf(raw: string): string | null {
  return parseLocalAppUrl(raw);
}

export function isLocalAppUrl(raw: string): boolean {
  return localAppUrlOf(raw) !== null;
}

/**
 * 界面发出的打开、刷新、关上按先后编号：只认最后发出的那一下的回话。
 * 先开甲再开乙、或开了又关，甲晚到的回话不能把窗格换回甲、也不能把关上的窗格再打开；
 * 主进程主动推来的状态（onPreviewState）不受这个限制，它本来就是最新的。
 */
let requestSeq = 0;

/** 发一下打开或刷新：回话（成或不成）只在它还是最后一下时才落地。 */
function sendOpen(send: () => Promise<PreviewStateViewLike>): void {
  const seq = ++requestSeq;
  void send()
    .then((view) => {
      if (seq === requestSeq) applyPreviewState(view);
    })
    .catch((error: unknown) => {
      if (seq === requestSeq) failOpen(error);
    });
}

/**
 * 主进程那边打开、刷新直接出错（没回状态）：不一直停在「正在打开…」，改成打不开并照原话写原因，
 * 窗格里的「重试」「改用系统默认程序打开」照常能用。
 */
function failOpen(error: unknown): void {
  const source = store.getState().source;
  store.setState({
    status: 'failed',
    visible: false,
    failure: {
      reason: 'load-failed',
      title: '打不开这个文件',
      message: messageOf(error),
      filePath: source?.kind === 'app' ? '' : (source?.path ?? ''),
    },
  });
}

/**
 * 从一个本机路径打开预览：能预览的类型才开，返回 false 时调用方照旧交默认程序。
 * 换源只换这一个窗格的来源，不新建窗格、不新建原生视图。
 */
export function openPreview(filePath: string): boolean {
  const api = bridge();
  const kind = previewKindOf(filePath);
  if (api === null || kind === null) {
    return false;
  }
  const source: PreviewSource = { path: filePath, name: previewNameOf(filePath), kind };
  store.setState({ open: true, status: 'loading', source, failure: null, visible: false });
  sendOpen(() => api.previewOpen({ path: filePath }));
  return true;
}

/**
 * 打开一个本机地址：先在门口判定，不是本机地址就不碰预览（不开窗格、不建原生视图），
 * 回那一句给填地址的地方显示；能开就换源打开，回 ''。没写协议的按 http 补上。
 */
export function openPreviewUrl(raw: string): string {
  const target = typedPreviewAddress(raw);
  const problem = previewAddressProblem(target);
  if (problem !== '') {
    return problem;
  }
  const api = bridge();
  if (api === null) {
    return '';
  }
  // 头上先写带端口的 host，和主进程回来的名字一样，不闪一下。
  const source: PreviewSource = { path: target, name: new URL(target).host, kind: 'app' };
  store.setState({ open: true, status: 'loading', source, failure: null, visible: false });
  sendOpen(() => api.previewOpen({ url: target }));
  return '';
}

/** 关上预览：原生视图只是藏起来，再打开还是同一个实例。 */
export function closePreview(): void {
  const api = bridge();
  // 关上也算一下：之前发出去、还没回话的打开，回来了也不再落地。
  requestSeq += 1;
  store.setState({ open: false, status: 'idle', source: null, failure: null, visible: false });
  void api?.previewHide().catch(() => undefined);
}

export function refreshPreview(): void {
  const api = bridge();
  const state = store.getState();
  if (api === null || state.source === null) {
    return;
  }
  store.setState({ status: 'loading', failure: null, visible: false });
  sendOpen(() => api.previewRefresh());
}

/** 只认完整路径（盘符开头或网络共享）：成员给的相对路径不知道相对谁，不拿去开。和主进程同一条规则。 */
export function isAbsoluteLocalPath(filePath: string): boolean {
  return /^(?:[A-Za-z]:[\\/]|\\\\[^\\]+\\|\/)/u.test(filePath.trim());
}

/** 交系统默认程序；能直接执行的类型主进程不开，只在文件夹里显示。 */
export function openWithDefaultApp(filePath: string): void {
  void bridge()
    ?.previewOpenExternal({ path: filePath })
    .catch(() => undefined);
}

/** 单击本机路径：能预览的进预览，别的交默认程序。 */
export function openLocalPath(filePath: string): void {
  if (!openPreview(filePath)) {
    openWithDefaultApp(filePath);
  }
}

export function revealLocalPath(filePath: string): void {
  void bridge()
    ?.previewReveal({ path: filePath })
    .catch(() => undefined);
}

export function openPreviewWithDefaultApp(): void {
  const api = bridge();
  const source = store.getState().source;
  if (api === null || source === null) {
    return;
  }
  const payload = source.kind === 'app' ? { url: source.path } : { path: source.path };
  void api.previewOpenExternal(payload).catch(() => undefined);
}

/** 上报原生视图该占多大：界面的占位格量出矩形，主进程照这个摆（View 没有 setAutoResize）。 */
export function reportPreviewBounds(
  bounds: { x: number; y: number; width: number; height: number },
  visible: boolean,
): void {
  const api = bridge();
  if (api === null) {
    return;
  }
  void api.previewSetBounds({ ...bounds, visible }).catch(() => undefined);
}

export async function capturePreviewSnapshot(): Promise<string> {
  const api = bridge();
  if (api === null) {
    return '';
  }
  try {
    return await api.previewSnapshot();
  } catch {
    return '';
  }
}

/** 只在应用起来时调一次：主进程每换一次源、改一次状态都推到这里。 */
export function startPreview(): () => void {
  const api = bridge();
  if (api === null) {
    return () => undefined;
  }
  const off = api.onPreviewState((view) => {
    applyPreviewState(view);
  });
  return off;
}

export function usePreview<T>(selector: (state: PreviewState) => T): T {
  return useStore(store, selector);
}

export function previewState(): PreviewState {
  return store.getState();
}

export function resetPreview(): void {
  lastRecorded = '';
  requestSeq += 1;
  store.setState(EMPTY);
}
