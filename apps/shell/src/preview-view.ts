/**
 * S26 预览窗格的主进程一侧：整台应用只建一个 WebContentsView，换内容只换源（loadURL），
 * 关闭只是藏起来，不销毁、不新建。尺寸由界面量好后经 IPC 报上来（View 没有 setAutoResize）。
 * 隔离：独立 partition、无 preload、沙箱、权限请求全拒、新窗口全拒、导航走白名单（E-01/E-07/E-23）。
 */
import { createReadStream } from 'node:fs';
import { realpath, stat } from 'node:fs/promises';
import { basename, dirname } from 'node:path';
import { Readable } from 'node:stream';
import { ipcMain, session, WebContentsView, type IpcMainInvokeEvent } from 'electron';
import { handOffToSystemBrowser } from './navigation';
import {
  PREVIEW_PARTITION,
  PREVIEW_SCHEME,
  contentTypeOf,
  isAbsoluteLocalPath,
  isAllowedPreviewUrl,
  isPreviewResourcePath,
  isPreviewSchemeUrl,
  parsePreviewFilePath,
  parseLocalAppUrl,
  openableWithDefaultApp,
  parseWebUrl,
  previewKindOf,
  previewUrlForFile,
} from './preview-scheme';
import {
  failedPreview,
  idlePreview,
  loadedPreview,
  loadingPreview,
  previewFailure,
  shownPreview,
  type PreviewFailureReason,
  type PreviewSourceView,
  type PreviewStateView,
} from './preview-state';

/** e2e 探针开关只在开发进程生效；正式包无论环境变量怎样都不开。 */
export function isPreviewTestMode(env: NodeJS.ProcessEnv, isPackaged: boolean): boolean {
  return !isPackaged && env['FENG_E2E_HIDDEN'] === '1';
}

export const PREVIEW_CHANNELS = {
  open: 'preview:open',
  refresh: 'preview:refresh',
  hide: 'preview:hide',
  show: 'preview:show',
  setBounds: 'preview:set-bounds',
  snapshot: 'preview:snapshot',
  state: 'preview:state',
  openExternal: 'preview:open-external',
  reveal: 'preview:reveal',
  pdfPage: 'preview:pdf-page',
  pdfZoom: 'preview:pdf-zoom',
  changed: 'preview:state-changed',
} as const;

export interface PreviewBounds {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

/** 控制器只用到视图的这几个方法：单测拿假视图顶替，不引真的 Electron。 */
export interface PreviewWebContentsLike {
  readonly id: number;
  loadURL(url: string): Promise<void>;
  capturePage(): Promise<{ toDataURL(): string }>;
  getTitle?(): string;
  setWindowOpenHandler(handler: (details: { url: string }) => { readonly action: 'deny' }): void;
  stop(): void;
  setZoomFactor(factor: number): void;
  on(event: string, listener: (...args: unknown[]) => void): void;
}

export interface PreviewViewLike {
  readonly webContents: PreviewWebContentsLike;
  setBounds(bounds: PreviewBounds): void;
  setVisible(visible: boolean): void;
  getVisible(): boolean;
  setBackgroundColor(color: string): void;
}

export interface PreviewController {
  setBounds(bounds: PreviewBounds, visible: boolean): PreviewStateView;
  openFile(filePath: string): Promise<PreviewStateView>;
  /** 本机应用与文件共用同一个视图，只换 loadURL 的来源。 */
  openUrl(raw: string): Promise<PreviewStateView>;
  refresh(): Promise<PreviewStateView>;
  hide(): PreviewStateView;
  show(): PreviewStateView;
  snapshot(): Promise<string>;
  /** PDF 翻页与缩放：仍然只换同一个视图里的地址/缩放，不新建查看器。 */
  gotoPdfPage(page: number): Promise<PreviewStateView>;
  setPdfZoom(factor: number): PreviewStateView;
  state(): PreviewStateView;
  viewCount(): number;
  viewId(): number | null;
  dispose(): void;
}

export interface PreviewControllerOptions {
  /** 把预览视图挂进窗口的 contentView。 */
  readonly attach: (view: PreviewViewLike) => void;
  /** 换源后把焦点交还宿主：一 loadURL 焦点就被预览抢走（调研页 §6.2）。 */
  readonly focusHost: () => void;
  /** 状态变化推给界面。 */
  readonly notify: (state: PreviewStateView) => void;
  readonly createView?: () => PreviewViewLike;
  readonly fileExists?: (filePath: string) => Promise<boolean>;
}

/** 预览视图的会话：权限请求一律拒绝，权限检查也一律拒绝。 */
export function previewSession(): Electron.Session {
  return session.fromPartition(PREVIEW_PARTITION);
}

export function installPreviewIsolation(): void {
  const preview = previewSession();
  preview.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
  preview.setPermissionCheckHandler(() => false);
  // webRequest 只覆盖 http/https/ws/wss：本地文件预览时这些外网请求一律拦下，
  // 页面拿不到网上的东西，也就带不走本机文件；file: 等协议由视图的导航守卫兜底。
  // 本机应用预览照旧：只拦非同源的主框架/子框架导航，脚本、图片、字体照常放行。
  // preview:// 是自定义协议，不经过 webRequest；落到这里的外网地址按当前预览来源分情况处理。
  preview.webRequest.onBeforeRequest(
    { urls: ['http://*/*', 'https://*/*', 'ws://*/*', 'wss://*/*'] },
    (details, callback) => {
      if (activePreviewPath !== '' && !isPreviewSchemeUrl(details.url)) {
        // 本地文件在预览：外网地址（含脚本、图片、字体、WebSocket）全拦。
        callback({ cancel: true });
        return;
      }
      const frame = details.resourceType === 'mainFrame' || details.resourceType === 'subFrame';
      if (frame && !isAllowedPreviewNavigation(details.url)) {
        if (details.resourceType === 'mainFrame' && redirectingOutside) {
          reportBlockedNavigation?.(details.url);
        }
        callback({ cancel: true });
        return;
      }
      callback({});
    },
  );
}

export type ByteRangeResult =
  | { readonly kind: 'ok'; readonly start: number; readonly end: number }
  | { readonly kind: 'ignore' }
  | { readonly kind: 'unsatisfiable' };

/** Chromium 的 PDF 查看器按 Range 分段取字节；不回 206 它就只给一张白板。 */
export function parseByteRange(header: string, size: number): ByteRangeResult {
  const match = /^bytes=(\d*)-(\d*)$/.exec(header.trim());
  // 多段 Range 明确忽略：本协议不拼 multipart/byteranges，按 RFC 允许回整份 200。
  if (match === null) {
    return { kind: 'ignore' };
  }
  if (size <= 0) {
    return { kind: 'unsatisfiable' };
  }
  const first = match[1] ?? '';
  const last = match[2] ?? '';
  if (first === '' && last === '') {
    return { kind: 'ignore' };
  }
  if (first === '') {
    const suffix = Number(last);
    if (!Number.isSafeInteger(suffix) || suffix < 1) {
      return { kind: 'unsatisfiable' };
    }
    return { kind: 'ok', start: Math.max(0, size - suffix), end: size - 1 };
  }
  const start = Number(first);
  const end = last === '' ? size - 1 : Number(last);
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end)) {
    return { kind: 'unsatisfiable' };
  }
  if (start >= size) {
    return { kind: 'unsatisfiable' };
  }
  if (start > end) {
    return { kind: 'ignore' };
  }
  return { kind: 'ok', start, end: Math.min(end, size - 1) };
}

/** 当前这一份预览的路径：协议只给它与同目录静态资源读盘。 */
let activePreviewPath = '';
/**
 * 换源那一刻核好的当前文件真实路径（realpath 之后）：读盘许可的一部分，和 activePreviewPath 同生同灭。
 * PDF 藏起再放回、按段读那一阵会并发来一串 Range 请求，原来每个请求都把当前文件重新 realpath 一遍，
 * 机器一忙其中一次没拿到（返回 null）就被当成越界回 403；当前文件本身直接用这条核好的路径，
 * 同目录资源也只再核目标一条。隐藏、放回都不碰它，只在换源、失败和销毁时跟着许可一起清。
 */
let activeRealSource: { readonly path: string; readonly real: string } | null = null;
/** 当前本机应用的 origin：页面内只准在同 origin 里跳，不准跑去别的端口或外网。 */
let activeAppOrigin = '';
/** 服务器重定向去外站：只拦并出失败页，不替用户点外链开浏览器。 */
let redirectingOutside = false;
/** 当前控制器用来把被 webRequest 拦下的主框架导航打成失败页。 */
let reportBlockedNavigation: ((url: string) => void) | null = null;
/** 收回读盘许可：路径和核好的真实路径一起清。 */
function revokePreviewGrant(): void {
  activePreviewPath = '';
  activeRealSource = null;
}

/** 每次加载一个序号；异步结果回来时序号不是最新那次就丢掉，旧加载不许改当前状态。 */
let loadSeq = 0;
/** 本次加载已经推过失败就不再推第二次，避免一次 302 连闪几屏。 */
let failedLoadSeq = -1;

export function isAllowedPreviewNavigation(raw: string): boolean {
  if (activeAppOrigin === '') {
    return false;
  }
  try {
    return new URL(raw).origin === activeAppOrigin;
  } catch {
    return false;
  }
}

function streamResponse(
  filePath: string,
  status: number,
  headers: Record<string, string>,
  start?: number,
  end?: number,
): Response {
  const stream =
    start === undefined ? createReadStream(filePath) : createReadStream(filePath, { start, end });
  return new Response(Readable.toWeb(stream) as ReadableStream<Uint8Array>, { status, headers });
}

/**
 * 本地文件只从预览会话里取：preview:// 这个协议注册在预览 partition 上，
 * 主界面和插件 iframe 都解不开这个地址；视图内也只能读当前文件与其同目录静态资源。
 */
/** 根和目标都先取真实路径：同目录里的符号链接指到外面，也会被 realpath 挡在范围外。 */
async function allowedResource(source: string, target: string): Promise<string | null> {
  if (source === '' || target === '') {
    return null;
  }
  const sourceDir = dirname(source);
  const sourceAtRoot = dirname(sourceDir) === sourceDir;
  const cached = activeRealSource?.path === source ? activeRealSource.real : null;
  // 读的就是当前文件本身（PDF 按段读全是这一种）：用换源时核好的真实路径，不再逐个请求 realpath。
  if (cached !== null && previewUrlForFile(source) === previewUrlForFile(target)) {
    return cached;
  }
  const [realSource, realTarget] = await Promise.all([
    cached ?? realpath(source).catch(() => null),
    realpath(target).catch(() => null),
  ]);
  // 判定通过后把 realpath 之后的真实路径交回，stat 与读流都用同一条，两次调用之间换不了实体。
  return realSource !== null &&
    realTarget !== null &&
    isPreviewResourcePath(realSource, realTarget, sourceAtRoot)
    ? realTarget
    : null;
}

export function attachPreviewProtocol(): void {
  previewSession().protocol.handle(PREVIEW_SCHEME, async (request) => {
    const filePath = parsePreviewFilePath(request.url);
    const realPath = filePath === null ? null : await allowedResource(activePreviewPath, filePath);
    if (realPath === null) {
      return new Response('禁止的地址', { status: 403 });
    }
    try {
      const info = await stat(realPath);
      if (!info.isFile()) {
        return new Response('文件不在了', { status: 404 });
      }
      const headers: Record<string, string> = {
        'content-type': contentTypeOf(realPath),
        'accept-ranges': 'bytes',
      };
      const range = request.headers.get('range');
      if (range !== null) {
        const part = parseByteRange(range, info.size);
        if (part.kind === 'unsatisfiable') {
          return new Response('范围不合法', {
            status: 416,
            headers: { ...headers, 'content-range': 'bytes */' + String(info.size) },
          });
        }
        if (part.kind === 'ok') {
          headers['content-range'] = `bytes ${part.start}-${part.end}/${info.size}`;
          headers['content-length'] = String(part.end - part.start + 1);
          return streamResponse(realPath, 206, headers, part.start, part.end);
        }
      }
      headers['content-length'] = String(info.size);
      return streamResponse(realPath, 200, headers);
    } catch {
      return new Response('文件不在了', { status: 404 });
    }
  });
}

function defaultCreateView(): PreviewViewLike {
  const view = new WebContentsView({
    webPreferences: {
      partition: PREVIEW_PARTITION,
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
      // Chromium 内置 PDF 查看器是插件文档，45.3.4 上不显式开就渲不出来；
      // 它是 webContents 级开关，同一视图里的 HTML 也能加载插件文档；风险由 preview:// 的
      // realpath + 当前预览目录子树白名单、本地文件预览时 http/https/ws/wss 全拦、
      // file: 等协议由导航守卫拦掉、权限全拒收住。主框架导航按 scheme/host 放行，
      // 实际读盘仍由协议层按当前预览目录子树判定。
      plugins: true,
    },
  });
  // 图片透明处透出白底，不跟深色底混成黑块。
  view.setBackgroundColor('#ffffff');
  return view;
}

async function defaultFileExists(filePath: string): Promise<boolean> {
  try {
    const info = await stat(filePath);
    return info.isFile();
  } catch {
    return false;
  }
}

export function createPreviewController(options: PreviewControllerOptions): PreviewController {
  const createView = options.createView ?? defaultCreateView;
  const fileExists = options.fileExists ?? defaultFileExists;
  let view: PreviewViewLike | null = null;
  let state: PreviewStateView = idlePreview();
  let bounds: PreviewBounds = { x: 0, y: 0, width: 0, height: 0 };

  function publish(next: PreviewStateView): PreviewStateView {
    state = next;
    options.notify(state);
    return state;
  }

  function sourceOf(filePath: string): PreviewSourceView | null {
    const kind = previewKindOf(filePath);
    return kind === null ? null : { path: filePath, name: basename(filePath), kind };
  }

  function sourceOfUrl(raw: string): PreviewSourceView {
    let name = '本机应用';
    try {
      // 页面标题要等加载完才有；加载前用带端口的 host 认得出是哪个本机应用。
      name = new URL(raw).host || '本机应用';
    } catch {
      // 格式不对时头上写「本机应用」，具体人话在正文。
    }
    return { path: raw, name, kind: 'app' };
  }

  function applyVisibility(): void {
    if (view === null) {
      return;
    }
    view.setBounds(bounds);
    view.setVisible(state.visible && bounds.width > 0 && bounds.height > 0);
  }

  function failWith(
    reason: PreviewFailureReason,
    reference: string,
    source: PreviewSourceView | null = sourceOf(reference),
    seq = loadSeq,
  ): PreviewStateView {
    if (seq === failedLoadSeq) {
      // 同一次加载的后续错误只记第一条；后一次加载会换序号，照常能出失败页。
      return state;
    }
    failedLoadSeq = seq;
    revokePreviewGrant();
    // 拦外站失败不清应用 origin：本机预览还在这份应用上，同源请求不能跟着失效。
    if (!redirectingOutside) {
      activeAppOrigin = '';
    }
    if (view !== null) {
      view.setVisible(false);
    }
    return publish(failedPreview(source, previewFailure(reason, reference), state.url));
  }

  function ensureView(): PreviewViewLike {
    if (view !== null) {
      return view;
    }
    const created = createView();
    created.webContents.setWindowOpenHandler(({ url }) => {
      handOffToSystemBrowser(url);
      return { action: 'deny' };
    });
    reportBlockedNavigation = (url) => {
      failWith('external-address', url, state.source ?? sourceOfUrl(url));
    };
    // webRequest 拦不到 file: 等协议，本地文件预览的导航守住 preview:// 这一条口子。
    created.webContents.on('will-navigate', (...args: unknown[]) => {
      const event = args[0] as { preventDefault?: () => void } | null;
      const url = typeof args[1] === 'string' ? args[1] : '';
      if (activePreviewPath !== '' && !isPreviewSchemeUrl(url)) {
        event?.preventDefault?.();
        reportBlockedNavigation?.(url);
      }
    });
    created.webContents.on('will-frame-navigate', (...args: unknown[]) => {
      const details = args[0] as { url?: unknown; preventDefault?: () => void } | null;
      const url = typeof details?.url === 'string' ? details.url : '';
      if (activePreviewPath !== '' && !isPreviewSchemeUrl(url)) {
        details?.preventDefault?.();
        reportBlockedNavigation?.(url);
      }
    });
    created.webContents.on('did-finish-load', () => {
      if (redirectingOutside) {
        return;
      }
      const source = state.source;
      if (source !== null) {
        const title = created.webContents.getTitle?.().trim() ?? '';
        const named = source.kind === 'app' && title !== '' ? { ...source, name: title } : source;
        publish(loadedPreview(named, state.url));
        applyVisibility();
      }
    });
    created.webContents.on('did-navigate', (_event, url, isMainFrame) => {
      if (redirectingOutside || isMainFrame === false || typeof url !== 'string') {
        return;
      }
      const source = state.source;
      if (source?.kind === 'app' && isAllowedPreviewNavigation(url)) {
        const title = created.webContents.getTitle?.().trim() ?? source.name;
        publish(loadedPreview({ ...source, path: url, name: title }, url));
        applyVisibility();
      }
    });
    created.webContents.on('did-navigate-in-page', (_event, url, isMainFrame) => {
      if (redirectingOutside || isMainFrame === false || typeof url !== 'string') {
        return;
      }
      // 只认当前已就绪文档的页内跳转：换源加载中到达的旧文档 in-page 事件不许抢先发 ready。
      if (state.status !== 'ready' || url.split('#')[0] !== state.url.split('#')[0]) {
        return;
      }
      const source = state.source;
      if (source?.kind === 'app' && isAllowedPreviewNavigation(url)) {
        const title = created.webContents.getTitle?.().trim() ?? source.name;
        publish(loadedPreview({ ...source, path: url, name: title }, url));
        applyVisibility();
      }
    });
    created.webContents.on('will-redirect', (...args: unknown[]) => {
      // Electron 45 真实签名是 (event, url, isInPlace, isMainFrame, ...)；
      // 旧形状 (event, details) 仍兼容，但地址与主帧标记都从事件参数归一后取。
      const details = args[1];
      const legacy = details as {
        url?: unknown;
        isMainFrame?: unknown;
        preventDefault?: () => void;
      } | null;
      const url =
        typeof details === 'string' ? details : typeof legacy?.url === 'string' ? legacy.url : '';
      const isMainFrame =
        typeof details === 'string' ? args[3] === true : legacy?.isMainFrame === true;
      if (!isMainFrame) {
        return;
      }
      if (isAllowedPreviewUrl(url) || isAllowedPreviewNavigation(url)) {
        return;
      }
      legacy?.preventDefault?.();
      redirectingOutside = true;
      created.webContents.stop();
      failWith('external-address', url, state.source ?? sourceOfUrl(url));
    });
    created.webContents.on('did-start-navigation', (...args: unknown[]) => {
      // Electron 45 的类型把 details 放第二参，运行时仍可能走旧的 (url, isInPlace, isMainFrame) 位置参。
      const details = args[1];
      const url =
        typeof details === 'string'
          ? details
          : typeof (details as { url?: unknown } | null)?.url === 'string'
            ? (details as { url: string }).url
            : '';
      const isMainFrame =
        typeof details === 'string'
          ? args[3] === true
          : (details as { isMainFrame?: unknown } | null)?.isMainFrame === true;
      if (isMainFrame && /^https?:\/\//i.test(url) && !isAllowedPreviewNavigation(url)) {
        if (redirectingOutside) {
          // will-redirect 已经停过并出过失败页，这里不重复停、不重复推。
          return;
        }
        handOffToSystemBrowser(url);
        // 只把外链交系统浏览器；webRequest 会取消越界请求，当前本机预览不换源。
      }
    });
    created.webContents.on('did-fail-load', (...args: unknown[]) => {
      const errorCode = typeof args[1] === 'number' ? args[1] : 0;
      // -3 是被后一次换源打断；外站 302 已由 will-redirect 出失败页，静默收尾。
      if (errorCode === -3 || args[4] === false || redirectingOutside) {
        return;
      }
      const source = state.source;
      if (source === null) {
        return;
      }
      // 事件只带失败地址，带上 basename 与当前来源比一次，旧加载不回写新换源状态。
      const failedUrl = typeof args[3] === 'string' ? args[3] : '';
      const failedPath = parsePreviewFilePath(failedUrl) ?? failedUrl.split(/[?#]/)[0] ?? '';
      if (basename(failedPath).toLowerCase() !== source.name.toLowerCase()) {
        return;
      }
      failWith('load-failed', source.path, source);
      applyVisibility();
    });
    options.attach(created);
    view = created;
    applyVisibility();
    return created;
  }

  async function openFile(filePath: string): Promise<PreviewStateView> {
    const seq = ++loadSeq;
    const target = typeof filePath === 'string' ? filePath.trim() : '';
    const source = sourceOf(target);
    if (source === null) {
      return failWith('unsupported', target);
    }
    if (!(await fileExists(target))) {
      return failWith('missing', target);
    }
    // 许可里的真实路径换源这一刻就核好：之后的按段读不再逐个请求重核当前文件。
    // 一时没核到也不拦这次打开，协议照旧逐个请求再核。
    const realSource = await realpath(target).catch(() => null);
    if (seq !== loadSeq) {
      // 核路径的工夫里已经换了别的源：这次不再改许可和状态。
      return state;
    }
    const created = ensureView();
    // 换源复位缩放：PDF 的倍数不能串到后面的网页、图片或另一份 PDF。
    if (state.source?.path !== target) {
      created.webContents.setZoomFactor(1);
    }
    activePreviewPath = target;
    activeRealSource = realSource === null ? null : { path: target, real: realSource };
    activeAppOrigin = '';
    redirectingOutside = false;
    const url = previewUrlForFile(target);
    publish(loadingPreview(source, url));
    applyVisibility();
    try {
      await created.webContents.loadURL(url);
    } catch {
      // 真失败由 did-fail-load 收口；这里只挡住被后一次换源打断的拒绝。
    }
    if (seq !== loadSeq) {
      // 换源与加载并发：后一次已经把序号顶掉，这次的结果不许回写当前状态。
      return state;
    }
    // 换源之后焦点落在预览里，交还宿主，键盘留在界面（调研页 §6.2）。
    options.focusHost();
    return state;
  }

  return {
    setBounds(next, visible) {
      bounds = {
        x: Math.round(next.x),
        y: Math.round(next.y),
        width: Math.max(0, Math.round(next.width)),
        height: Math.max(0, Math.round(next.height)),
      };
      const wanted = visible && state.status === 'ready';
      if (wanted !== state.visible) {
        state = { ...state, visible: wanted };
        options.notify(state);
      }
      applyVisibility();
      return state;
    },

    openFile,

    async openUrl(raw) {
      const seq = ++loadSeq;
      const target = typeof raw === 'string' ? raw.trim() : '';
      const source = sourceOfUrl(target);
      const local = parseLocalAppUrl(target);
      if (local === null) {
        return failWith(
          parseWebUrl(target) === null ? 'invalid-address' : 'external-address',
          target,
          source,
        );
      }
      const created = ensureView();
      if (state.source?.path !== local) {
        created.webContents.setZoomFactor(1);
      }
      revokePreviewGrant();
      activeAppOrigin = new URL(local).origin;
      redirectingOutside = false;
      publish(loadingPreview(source, local));
      applyVisibility();
      try {
        await created.webContents.loadURL(local);
      } catch {
        if (seq === loadSeq) {
          return failWith('load-failed', local, source);
        }
        // 序号已被后一次加载顶掉：这次失败属于旧来源，丢掉。
        return state;
      }
      if (seq !== loadSeq) {
        return state;
      }
      options.focusHost();
      return state;
    },

    async refresh() {
      const source = state.source;
      if (source === null) {
        return state;
      }
      return source.kind === 'app' ? await this.openUrl(source.path) : await openFile(source.path);
    },

    hide() {
      // 关上预览只是把视图藏起来：不销毁、不新建，也不清读盘许可；
      // 许可只在换源、失败和销毁时清，藏起来再 show() 还能接着读当前文件。
      if (view !== null) {
        view.setVisible(false);
      }
      return publish(idlePreview());
    },

    show() {
      const next = publish(shownPreview(state));
      applyVisibility();
      return next;
    },

    async gotoPdfPage(page) {
      const seq = ++loadSeq;
      const source = state.source;
      if (
        source?.kind !== 'pdf' ||
        view === null ||
        !Number.isSafeInteger(page) ||
        page < 1 ||
        page > 10000
      ) {
        return state;
      }
      const url = `${previewUrlForFile(source.path)}#page=${page}`;
      // 同一份文档换 #page 是 in-page 导航，不依赖 did-finish-load：保持 ready，别把预览藏起来。
      try {
        await view.webContents.loadURL(url);
      } catch (error: unknown) {
        // 同一份文档换 #page 时，上一次加载可能被 in-page 导航打断；这不是打不开。
        const rawCode =
          typeof error === 'object' && error !== null
            ? (error as { code?: unknown }).code
            : undefined;
        const code = typeof rawCode === 'number' || typeof rawCode === 'string' ? rawCode : '';
        const message = error instanceof Error ? error.message : String(error);
        // 只有 ERR_ABORTED（-3）算翻页被打断；ERR_FAILED 等真失败走打不开页。
        const aborted =
          code === -3 || code === '-3' || code === 'ERR_ABORTED' || message.includes('ERR_ABORTED');
        if (seq !== loadSeq) {
          // 换源与翻页撞车：这次是旧加载的结果，不回写当前状态。
          return state;
        }
        if (aborted) {
          const ready = publish(loadedPreview(source, url));
          applyVisibility();
          options.focusHost();
          return ready;
        }
        return failWith('load-failed', source.path);
      }
      if (seq !== loadSeq) {
        return state;
      }
      const next = publish(loadedPreview(source, url));
      applyVisibility();
      options.focusHost();
      return next;
    },

    setPdfZoom(factor) {
      if (view === null || state.source?.kind !== 'pdf') {
        return state;
      }
      const safe = Math.min(5, Math.max(0.25, factor));
      view.webContents.setZoomFactor(safe);
      return state;
    },

    async snapshot() {
      if (view === null) {
        return '';
      }
      // 合成器还没画完时 capturePage 会抛错，隔一会儿再试两次；三次都拿不到才认失败。
      for (let attempt = 0; attempt < 3; attempt += 1) {
        try {
          const image = await view.webContents.capturePage();
          return image.toDataURL();
        } catch {
          await new Promise((resolve) => setTimeout(resolve, 120));
        }
      }
      return '';
    },

    state() {
      return state;
    },

    viewCount() {
      return view === null ? 0 : 1;
    },

    viewId() {
      return view === null ? null : view.webContents.id;
    },

    dispose() {
      revokePreviewGrant();
      activeAppOrigin = '';
      redirectingOutside = false;
      reportBlockedNavigation = null;
      view = null;
      state = idlePreview();
    },
  };
}

export interface PreviewIpcOptions {
  readonly isAllowedOrigin: (origin: string | null) => boolean;
  /** PDF 翻页/缩放只给 e2e 探针，正式包不挂这两个通道。 */
  readonly testMode?: boolean;
  /** 用系统默认程序打开这个文件。 */
  readonly openPath: (filePath: string) => Promise<void>;
  /** 在资源管理器里显示并选中这个文件。 */
  readonly revealPath?: (filePath: string) => void;
  /** 本机应用地址交系统浏览器。 */
  readonly openUrl?: (url: string) => Promise<void>;
}

type PreviewHandler = (event: IpcMainInvokeEvent, payload: unknown) => unknown;

function record(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

export function registerPreviewIpc(
  controller: PreviewController,
  options: PreviewIpcOptions,
): () => void {
  // 每个处理器先看来源：只有主界面自己的 origin 能调（E-04）。
  const guard = (event: IpcMainInvokeEvent): void => {
    if (!options.isAllowedOrigin(event.senderFrame?.origin ?? null)) {
      throw new Error('页面来源不被允许');
    }
  };

  const handlers = new Map<string, PreviewHandler>([
    [
      PREVIEW_CHANNELS.open,
      async (event, payload) => {
        guard(event);
        const body = record(payload);
        const path = body['path'];
        const url = body['url'];
        if (typeof path === 'string' && url === undefined) {
          return await controller.openFile(path);
        }
        if (typeof url === 'string' && path === undefined) {
          return await controller.openUrl(url);
        }
        throw new Error('预览来源不合法');
      },
    ],
    [
      PREVIEW_CHANNELS.refresh,
      async (event) => {
        guard(event);
        return await controller.refresh();
      },
    ],
    [
      PREVIEW_CHANNELS.hide,
      (event) => {
        guard(event);
        return controller.hide();
      },
    ],
    [
      PREVIEW_CHANNELS.show,
      (event) => {
        guard(event);
        return controller.show();
      },
    ],
    [
      PREVIEW_CHANNELS.setBounds,
      (event, payload) => {
        guard(event);
        const body = record(payload);
        const number = (value: unknown): number => (typeof value === 'number' ? value : 0);
        return controller.setBounds(
          {
            x: number(body['x']),
            y: number(body['y']),
            width: number(body['width']),
            height: number(body['height']),
          },
          body['visible'] === true,
        );
      },
    ],
    [
      PREVIEW_CHANNELS.snapshot,
      async (event) => {
        guard(event);
        return await controller.snapshot();
      },
    ],
    [
      PREVIEW_CHANNELS.state,
      (event) => {
        guard(event);
        return controller.state();
      },
    ],
    [
      PREVIEW_CHANNELS.pdfPage,
      async (event, payload) => {
        guard(event);
        const page = record(payload)['page'];
        if (typeof page !== 'number' || !Number.isSafeInteger(page) || page < 1 || page > 10000) {
          throw new Error('页码不合法');
        }
        return await controller.gotoPdfPage(page);
      },
    ],
    [
      PREVIEW_CHANNELS.pdfZoom,
      (event, payload) => {
        guard(event);
        const factor = record(payload)['factor'];
        if (typeof factor !== 'number' || !Number.isFinite(factor) || factor <= 0) {
          throw new Error('缩放不合法');
        }
        return controller.setPdfZoom(factor);
      },
    ],
    [
      PREVIEW_CHANNELS.openExternal,
      async (event, payload) => {
        guard(event);
        const body = record(payload);
        const path = body['path'];
        const url = body['url'];
        if (typeof path === 'string' && url === undefined && previewKindOf(path) !== null) {
          await options.openPath(path);
          return true;
        }
        // 证据里、附件里的本机路径：看的类型和文件夹交默认程序；能直接执行的只在文件夹里显示，回 false
        if (typeof path === 'string' && url === undefined && isAbsoluteLocalPath(path)) {
          const folder = await stat(path).then(
            (info) => info.isDirectory(),
            () => false,
          );
          if (folder || openableWithDefaultApp(path)) {
            await options.openPath(path);
            return true;
          }
          if (options.revealPath !== undefined) {
            options.revealPath(path);
            return false;
          }
        }
        if (
          typeof url === 'string' &&
          path === undefined &&
          parseLocalAppUrl(url) !== null &&
          options.openUrl !== undefined
        ) {
          await options.openUrl(url);
          return true;
        }
        throw new Error('预览来源不合法');
      },
    ],
    [
      PREVIEW_CHANNELS.reveal,
      (event, payload) => {
        guard(event);
        const path = record(payload)['path'];
        if (
          typeof path !== 'string' ||
          !isAbsoluteLocalPath(path) ||
          options.revealPath === undefined
        ) {
          throw new Error('路径不完整，没法在文件夹里显示');
        }
        options.revealPath(path);
        return true;
      },
    ],
  ]);

  if (options.testMode !== true) {
    handlers.delete(PREVIEW_CHANNELS.pdfPage);
    handlers.delete(PREVIEW_CHANNELS.pdfZoom);
  }

  for (const [channel, handler] of handlers) {
    ipcMain.handle(channel, handler);
  }
  return () => {
    for (const channel of handlers.keys()) {
      ipcMain.removeHandler(channel);
    }
  };
}
