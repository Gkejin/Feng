/**
 * 随手记的外壳底座：只管「呼出来、收图、交给插件」三件事，条目怎么存、怎么筛、怎么脱敏都在 plugins/quick-memo。
 * - 速记小窗：默认置顶、无边框、不进任务栏，标题栏的图钉能关掉置顶（关掉后进任务栏，被盖住也找得回）；主窗口关着、收在托盘里也能一键呼出，第一次呼出后藏着复用，下次瞬开。
 * - 悬浮按钮：设置里打开才有，屏幕边缘一个可拖的小圆钮，点一下呼出速记小窗。
 * - 截图：Ctrl+V 时由主进程直接读系统剪贴板的图，先留在内存；按 Enter 才写进
 *   插件数据/quick-memo/随手记/附件/，再把相对路径交给插件。图片字节不过基座的 ws（64 KB 上限），
 *   取消（Esc）就丢掉，不留孤儿文件。
 * - 来源：呼出时在后台读一次前台窗口（见 foreground-window.ts），读到再补进框里，读不到就不显示。
 * 窗口、剪贴板、文件、发命令、读前台窗口都由调用方注入，单测不碰 Electron。
 */
import { join } from 'node:path';
import {
  QUICK_MEMO_ATTACHMENT_DIR,
  QUICK_MEMO_DIR,
  QUICK_MEMO_MAX_ATTACHMENTS,
  QUICK_MEMO_MAX_TEXT_LENGTH,
  QUICK_MEMO_STATE_EVENT,
  quickMemoTextLength,
  quickMemoThumbnailName,
} from '@feng/contracts';
import type { ForegroundSource } from './foreground-window';

/** 两张页面共用的专属预加载通道；apps/shell/quick-memo-preload.ts 里照抄同样的名字。 */
export const QUICK_MEMO_INVOKE_CHANNEL = 'quick-memo:invoke';
export const QUICK_MEMO_FLOAT_CHANNEL = 'quick-memo:float';
export const QUICK_MEMO_OPEN_CHANNEL = 'quick-memo:open';
export const QUICK_MEMO_SOURCE_CHANNEL = 'quick-memo:source';
/** 小窗置顶开关变了（图钉按钮点的、设置里改的）：推给小窗，图钉按钮跟着换样子。 */
export const QUICK_MEMO_PINNED_CHANNEL = 'quick-memo:pinned';

export const QUICK_MEMO_PLUGIN_ID = 'quick-memo';
/** 随手记的数据都在插件数据目录的这个文件夹里；附件在它下面的「附件」里，条目里记的是相对随手记文件夹的路径。 */
export const MEMO_FOLDER = QUICK_MEMO_DIR;
export const ATTACHMENT_FOLDER = QUICK_MEMO_ATTACHMENT_DIR;

/** 一条最多带几张图（和插件同一份上限）。 */
export const MAX_IMAGES = QUICK_MEMO_MAX_ATTACHMENTS;
/** 一张图最多多大（PNG 编码后）。 */
export const MAX_IMAGE_BYTES = 20 * 1024 * 1024;
/** 正文最多多少字：按字算，和插件、整页同一份上限。 */
export const MAX_TEXT_LENGTH = QUICK_MEMO_MAX_TEXT_LENGTH;
/** 等插件回执最多等多久。 */
export const REPLY_TIMEOUT_MS = 10_000;

export const CAPTURE_SIZE = { width: 520, height: 248 } as const;
export const FLOAT_SIZE = { width: 40, height: 40 } as const;

export const NOT_ENABLED = '随手记插件没开，到插件中心开启后再记';
export const TIMED_OUT = '随手记没回话，稍后再按一次 Enter 试试';
export const EMPTY_TEXT = '先写点什么再保存';
export const NO_IMAGE = '剪贴板里没有图片';
export const TOO_MANY_IMAGES = `一条最多带 ${MAX_IMAGES} 张图`;
export const IMAGE_TOO_LARGE = '这张图太大了（超过 20 MB），没收';
export const TEXT_TOO_LONG = `一条最多 ${MAX_TEXT_LENGTH} 字，先删短一点`;

export interface Rect {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

/** 本模块用到的窗口能力；BrowserWindow 天然满足。 */
export interface QuickMemoWindow {
  isDestroyed(): boolean;
  isVisible(): boolean;
  show(): void;
  showInactive(): void;
  hide(): void;
  focus(): void;
  destroy(): void;
  setPosition(x: number, y: number): void;
  getPosition(): number[];
  setAlwaysOnTop(flag: boolean): void;
  setSkipTaskbar(skip: boolean): void;
  getNativeWindowHandle(): Buffer;
  loadURL(url: string): Promise<void>;
  on(event: 'closed', listener: () => void): unknown;
  readonly webContents: {
    readonly id: number;
    isDestroyed(): boolean;
    send(channel: string, ...args: unknown[]): void;
  };
}

export interface ClipboardImage {
  readonly png: Buffer;
  /** 小缩略图的 data: 地址，只给速记框显示。 */
  readonly thumb: string;
}

export interface QuickMemoFs {
  mkdir(path: string): Promise<void>;
  writeFile(path: string, data: Buffer): Promise<void>;
  remove(path: string): Promise<void>;
}

export interface QuickMemoHostDeps {
  /** 建一扇窗；kind 决定用哪套窗口参数，页面由本模块装。 */
  createWindow(kind: 'capture' | 'float'): QuickMemoWindow;
  /** 两张页面的地址。 */
  pageUrl(kind: 'capture' | 'float'): string;
  /** 读剪贴板里的图；没有图给 null。 */
  readClipboardImage(): Promise<ClipboardImage | null>;
  /** 光标所在屏幕的工作区（去掉任务栏）。 */
  cursorWorkArea(): Rect;
  /** 某个点所在屏幕的工作区。 */
  workAreaAt(x: number, y: number): Rect;
  /** 插件数据目录：插件数据/quick-memo。 */
  pluginDataDir: string;
  fs: QuickMemoFs;
  /** 发一条命令给随手记插件；插件没开、基座没连上就抛错。 */
  sendCommand(payload: Record<string, unknown>): Promise<unknown>;
  /** 读前台窗口；skip 里是风自己的窗口句柄。 */
  probe(skipHandles: readonly string[]): Promise<ForegroundSource | null>;
  /** 窗口句柄读成十进制字符串。 */
  handleOf(window: QuickMemoWindow): string | null;
  now?: () => Date;
  randomId?: () => string;
  replyTimeoutMs?: number;
  warn?: (message: string, error?: unknown) => void;
  /** 小窗上点了图钉：把新值记进设置，下次启动、设置页都认这个值。没给就只在这次生效。 */
  savePinned?: (on: boolean) => void;
}

export type InvokeResult =
  | { readonly ok: true; readonly id?: string; readonly thumb?: string }
  | { readonly ok: false; readonly error: string };

export interface QuickMemoHost {
  /** 呼出速记小窗（快捷键、托盘、悬浮按钮都走这里）。 */
  open(): Promise<void>;
  /** 悬浮按钮开关，跟设置走。 */
  setFloatingButton(on: boolean): Promise<void>;
  /** 小窗置顶开关，跟设置走：开着压在别的窗口上面、不进任务栏；关掉是普通窗口、进任务栏好找回。 */
  setPinned(on: boolean): void;
  /**
   * 随手记插件装上或关掉：关掉时藏起悬浮按钮、收起小框、快捷键托盘按下也不再弹；
   * 装回来按设置把悬浮按钮摆回去。外壳收到插件装载、卸载事件时调。
   */
  setPluginLoaded(on: boolean): Promise<void>;
  /** 速记小窗的 invoke；sender 不是那扇窗就拒。 */
  handleInvoke(senderId: number, payload: unknown): Promise<InvokeResult>;
  /** 悬浮按钮发来的拖动、点击；sender 不是那扇窗就不理。 */
  handleFloat(senderId: number, payload: unknown): void;
  /** 壳收到插件事件时调它；认领了这一条回执返回 true。 */
  acceptEvent(event: unknown): boolean;
  /** 退出时收掉两扇窗、清掉等着的回执。 */
  dispose(): void;
}

interface PendingImage {
  readonly id: string;
  readonly png: Buffer;
  /** 小框里显示的那张缩略图（PNG data: 地址）；保存时另存一份给整页显示，整页不用读原图。 */
  readonly thumb: string;
}

/** 缩略图文件名：起名规矩只在 contracts 的 quickMemoThumbnailName。 */
export const thumbnailName = quickMemoThumbnailName;

/** data:image/png;base64,… 解成字节；不是 PNG 的 data: 地址给 null，不存。 */
function pngBytesOf(dataUrl: string): Buffer | null {
  const prefix = 'data:image/png;base64,';
  if (!dataUrl.startsWith(prefix)) return null;
  const bytes = Buffer.from(dataUrl.slice(prefix.length), 'base64');
  return bytes.length === 0 ? null : bytes;
}

/** 等回话超时的那次保存：命令已送出，插件可能稍后照样存下，所以图先不删。 */
interface TimedOutSave {
  readonly requestId: string;
  /** 正文、带不带来源、哪几张图拼成的指纹：同一份草稿再按 Enter 才沿用这次的请求号和图。 */
  readonly key: string;
  readonly names: readonly string[];
  readonly written: readonly string[];
}

interface Waiter {
  readonly resolve: (state: Record<string, unknown>) => void;
  readonly reject: (error: Error) => void;
  readonly timer: NodeJS.Timeout;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function pad(value: number): string {
  return String(value).padStart(2, '0');
}

/** 附件文件名：时间戳加随机段，只有数字、字母和连字符，不带用户给的任何东西。 */
export function attachmentName(now: Date, random: string): string {
  const stamp = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
  const safe = random.replace(/[^a-zA-Z0-9]/gu, '').slice(0, 12) || '0';
  return `${stamp}-${safe}.png`;
}

/** 速记小窗摆在光标所在屏幕上方偏中，像系统搜索框那样。 */
export function capturePosition(area: Rect): { x: number; y: number } {
  return {
    x: Math.round(area.x + (area.width - CAPTURE_SIZE.width) / 2),
    y: Math.round(area.y + area.height * 0.22),
  };
}

/** 悬浮按钮第一次出来的位置：主屏右边缘、偏下。 */
export function floatDefaultPosition(area: Rect): { x: number; y: number } {
  return {
    x: area.x + area.width - FLOAT_SIZE.width - 2,
    y: Math.round(area.y + area.height * 0.6),
  };
}

/** 松手时贴回最近的左右边，上下夹在工作区里。 */
export function snapToEdge(
  position: { x: number; y: number },
  area: Rect,
): { x: number; y: number } {
  const centerX = position.x + FLOAT_SIZE.width / 2;
  const left = centerX < area.x + area.width / 2;
  const x = left ? area.x + 2 : area.x + area.width - FLOAT_SIZE.width - 2;
  const y = Math.min(
    Math.max(position.y, area.y + 2),
    area.y + area.height - FLOAT_SIZE.height - 2,
  );
  return { x, y: Math.round(y) };
}

export function createQuickMemoHost(deps: QuickMemoHostDeps): QuickMemoHost {
  const now = deps.now ?? (() => new Date());
  const randomId =
    deps.randomId ?? (() => Math.random().toString(36).slice(2, 10) + Date.now().toString(36));
  const warn = deps.warn ?? ((message, error) => console.warn(message, error));
  const replyTimeoutMs = deps.replyTimeoutMs ?? REPLY_TIMEOUT_MS;
  const waiters = new Map<string, Waiter>();

  let capture: QuickMemoWindow | null = null;
  let captureLoading: Promise<QuickMemoWindow> | null = null;
  let float: QuickMemoWindow | null = null;
  let floatWanted = false;
  /** 随手记插件在不在：不知道之前当它在（基座还没连上时照旧能呼出），收到插件清单再改。 */
  let pluginLoaded = true;
  /** 小窗置顶：设置没到之前按默认开着，和以前一样。 */
  let pinned = true;
  let floatPosition: { x: number; y: number } | null = null;
  let dragStart: { x: number; y: number } | null = null;
  let seq = 0;
  let images: PendingImage[] = [];
  let source: ForegroundSource | null = null;
  let saving = false;
  let disposed = false;
  /** 刚超时的那次保存：同一份草稿再按 Enter 用同一个请求号重发，插件按它去重，不多存一条。 */
  let timedOut: TimedOutSave | null = null;
  /** 超时后还没等到回话的请求和它写的图：迟到的回话说没存成才删图，存成了图正好被条目用着。 */
  const late = new Map<string, readonly string[]>();

  function alive(window: QuickMemoWindow | null): window is QuickMemoWindow {
    return window !== null && !window.isDestroyed();
  }

  function sendTo(window: QuickMemoWindow | null, channel: string, value: unknown): void {
    if (!alive(window) || window.webContents.isDestroyed()) return;
    window.webContents.send(channel, value);
  }

  async function ensureCapture(): Promise<QuickMemoWindow> {
    if (alive(capture)) return capture;
    if (captureLoading !== null) return captureLoading;
    captureLoading = (async () => {
      const window = deps.createWindow('capture');
      window.on('closed', () => {
        if (capture === window) capture = null;
        images = [];
      });
      applyPinned(window);
      await window.loadURL(deps.pageUrl('capture'));
      capture = window;
      return window;
    })();
    try {
      return await captureLoading;
    } finally {
      captureLoading = null;
    }
  }

  /** 置顶和进不进任务栏一起换：不置顶的小窗会被别的窗口盖住，没有任务栏按钮就再也找不回来。 */
  function applyPinned(window: QuickMemoWindow): void {
    window.setAlwaysOnTop(pinned);
    window.setSkipTaskbar(pinned);
  }

  function setPinned(on: boolean): void {
    if (pinned === on) return;
    pinned = on;
    if (!alive(capture)) return;
    applyPinned(capture);
    sendTo(capture, QUICK_MEMO_PINNED_CHANNEL, { pinned });
  }

  function ownHandles(): string[] {
    const handles: string[] = [];
    for (const window of [capture, float]) {
      if (!alive(window)) continue;
      const handle = deps.handleOf(window);
      if (handle !== null) handles.push(handle);
    }
    return handles;
  }

  function clearDraft(): void {
    images = [];
    source = null;
    // 草稿丢了就不再沿用；那次写的图仍留在 late 里，等迟到的回话决定删不删。
    timedOut = null;
  }

  async function open(): Promise<void> {
    if (disposed || !pluginLoaded) return;
    const window = await ensureCapture();
    const fresh = !window.isVisible();
    if (fresh) {
      seq += 1;
      clearDraft();
      const position = capturePosition(deps.cursorWorkArea());
      window.setPosition(position.x, position.y);
    }
    window.show();
    window.focus();
    sendTo(window, QUICK_MEMO_OPEN_CHANNEL, { seq, fresh, pinned });
    if (!fresh) return;
    // 不等：框先出来能打字，来源读到再补上；读的期间又呼出了一次新的，旧结果作废。
    const mine = seq;
    void deps.probe(ownHandles()).then((found) => {
      if (found === null || mine !== seq || !alive(capture)) return;
      source = found;
      sendTo(capture, QUICK_MEMO_SOURCE_CHANNEL, { seq: mine, source: found });
    });
  }

  function hideCapture(): void {
    clearDraft();
    seq += 1;
    if (alive(capture)) capture.hide();
  }

  function waitReply(requestId: string): Promise<Record<string, unknown>> {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        waiters.delete(requestId);
        reject(new Error(TIMED_OUT));
      }, replyTimeoutMs);
      waiters.set(requestId, { resolve, reject, timer });
    });
  }

  function dropWaiter(requestId: string): void {
    const waiter = waiters.get(requestId);
    if (waiter === undefined) return;
    clearTimeout(waiter.timer);
    waiters.delete(requestId);
  }

  async function removeWritten(paths: readonly string[]): Promise<void> {
    for (const path of paths) {
      try {
        await deps.fs.remove(path);
      } catch (error: unknown) {
        warn('随手记没存成，清理刚写的图没清掉', error);
      }
    }
  }

  async function save(payload: Record<string, unknown>): Promise<InvokeResult> {
    if (saving) return { ok: false, error: '正在保存，稍等一下' };
    const text = typeof payload['text'] === 'string' ? payload['text'].trim() : '';
    if (text === '' && images.length === 0) return { ok: false, error: EMPTY_TEXT };
    // 按字数，不按 UTF-16 码元：表情、生僻字算一个字，和插件那边数法一致（原先按码元，插件按字，对不上）。
    if (quickMemoTextLength(text) > MAX_TEXT_LENGTH) return { ok: false, error: TEXT_TOO_LONG };
    const keepSource = payload['keepSource'] === true;
    saving = true;
    const key = JSON.stringify([text, keepSource, images.map((image) => image.id)]);
    // 上次超时、这次还是同一份草稿：沿用那次的请求号和已写的图，插件那边只会有一条。
    const retry = timedOut !== null && timedOut.key === key ? timedOut : null;
    const written: string[] = retry === null ? [] : [...retry.written];
    const names: string[] = retry === null ? [] : [...retry.names];
    const requestId = retry?.requestId ?? `quick-memo-${randomId()}`;
    /** 这次没存成时收尾：沿用的那批图之前的命令可能还会存下，不删；新写的才删。 */
    const dropWritten = async (): Promise<void> => {
      if (retry === null) await removeWritten(written);
    };
    try {
      if (retry === null && images.length > 0) {
        const dir = join(deps.pluginDataDir, MEMO_FOLDER, ATTACHMENT_FOLDER);
        await deps.fs.mkdir(dir);
        for (const image of images) {
          const name = attachmentName(now(), randomId());
          const path = join(dir, name);
          await deps.fs.writeFile(path, image.png);
          written.push(path);
          names.push(`${ATTACHMENT_FOLDER}/${name}`);
          // 缩略图另存一张：整页列表只读这张小的，不把原图整张读进界面。没存成不挡保存，整页回落读原图。
          const thumb = pngBytesOf(image.thumb);
          if (thumb !== null) {
            const thumbPath = join(dir, thumbnailName(name));
            try {
              await deps.fs.writeFile(thumbPath, thumb);
              written.push(thumbPath);
            } catch (error: unknown) {
              warn('随手记缩略图没存上，整页会读原图', error);
            }
          }
        }
      }
      const reply = waitReply(requestId);
      // 先挂上等待再发：回执可能比 sendCommand 的返回还早到。
      reply.catch(() => undefined);
      try {
        await deps.sendCommand({
          op: 'memo.add',
          requestId,
          text,
          source: keepSource ? source : null,
          attachments: names,
          via: 'capture',
        });
      } catch (error: unknown) {
        dropWaiter(requestId);
        await dropWritten();
        // 内容太大没发出去（连接没断）就照实说；别的发不出去多半是插件没开。
        const message = error instanceof Error ? error.message : '';
        return { ok: false, error: message.includes('这条内容太大') ? message : NOT_ENABLED };
      }
      const state = await reply;
      late.delete(requestId);
      timedOut = null;
      if (state['ok'] !== true) {
        // 插件明说没存成：这批图（含沿用的）都没人用了，删掉。
        await removeWritten(written);
        const reason = state['error'];
        return {
          ok: false,
          error: typeof reason === 'string' && reason !== '' ? reason : NOT_ENABLED,
        };
      }
      hideCapture();
      return { ok: true };
    } catch (error: unknown) {
      dropWaiter(requestId);
      if (error instanceof Error && error.message === TIMED_OUT) {
        // 命令已经送到，只是插件还没回话（写队列排着、磁盘慢）：图先留着，等迟到的回话或下一次 Enter。
        timedOut = { requestId, key, names, written };
        late.set(requestId, written);
        return { ok: false, error: TIMED_OUT };
      }
      await dropWritten();
      return { ok: false, error: error instanceof Error ? error.message : NOT_ENABLED };
    } finally {
      saving = false;
    }
  }

  async function pasteImage(): Promise<InvokeResult> {
    if (images.length >= MAX_IMAGES) return { ok: false, error: TOO_MANY_IMAGES };
    let image: ClipboardImage | null;
    try {
      image = await deps.readClipboardImage();
    } catch (error: unknown) {
      warn('随手记读剪贴板的图没读到', error);
      image = null;
    }
    if (image === null || image.png.length === 0) return { ok: false, error: NO_IMAGE };
    if (image.png.length > MAX_IMAGE_BYTES) return { ok: false, error: IMAGE_TOO_LARGE };
    const id = `img-${randomId()}`;
    images = [...images, { id, png: image.png, thumb: image.thumb }];
    return { ok: true, id, thumb: image.thumb };
  }

  async function handleInvoke(senderId: number, payload: unknown): Promise<InvokeResult> {
    if (!alive(capture) || capture.webContents.id !== senderId) {
      return { ok: false, error: '页面来源不被允许' };
    }
    if (!isRecord(payload)) return { ok: false, error: '随手记命令格式不对' };
    switch (payload['action']) {
      case 'ready':
        return { ok: true };
      case 'save':
        return save(payload);
      case 'cancel':
        hideCapture();
        return { ok: true };
      case 'pasteImage':
        return pasteImage();
      case 'setPinned': {
        // 图钉按钮：先换窗口再记设置；设置回推时值没变，setPinned 不再重复动窗口。
        const on = payload['pinned'] === true;
        setPinned(on);
        try {
          deps.savePinned?.(on);
        } catch (error: unknown) {
          warn('随手记置顶没记进设置', error);
        }
        return { ok: true };
      }
      case 'removeImage': {
        const id = payload['id'];
        images = images.filter((image) => image.id !== id);
        return { ok: true };
      }
      default:
        return { ok: false, error: '随手记命令不在白名单里' };
    }
  }

  function handleFloat(senderId: number, payload: unknown): void {
    if (!alive(float) || float.webContents.id !== senderId || !isRecord(payload)) return;
    const window = float;
    switch (payload['action']) {
      case 'open':
        void open().catch((error: unknown) => warn('随手记小窗没打开', error));
        return;
      case 'dragStart': {
        const [x = 0, y = 0] = window.getPosition();
        dragStart = { x, y };
        return;
      }
      case 'drag': {
        const dx = payload['dx'];
        const dy = payload['dy'];
        if (dragStart === null || typeof dx !== 'number' || typeof dy !== 'number') return;
        if (!Number.isFinite(dx) || !Number.isFinite(dy)) return;
        window.setPosition(Math.round(dragStart.x + dx), Math.round(dragStart.y + dy));
        return;
      }
      case 'dragEnd': {
        dragStart = null;
        const [x = 0, y = 0] = window.getPosition();
        const snapped = snapToEdge(
          { x, y },
          deps.workAreaAt(x + FLOAT_SIZE.width / 2, y + FLOAT_SIZE.height / 2),
        );
        floatPosition = snapped;
        window.setPosition(snapped.x, snapped.y);
        return;
      }
      default:
        return;
    }
  }

  async function setFloatingButton(on: boolean): Promise<void> {
    floatWanted = on;
    if (disposed) return;
    // 插件关着：只记下设置要不要，按钮先不摆，插件装回来再摆。
    if (!on || !pluginLoaded) {
      // 只藏不毁：开机只起后台、没有主窗口时，毁掉最后一扇窗会触发「窗口全关」把外壳退掉。
      if (alive(float)) float.hide();
      return;
    }
    if (alive(float)) {
      float.showInactive();
      return;
    }
    const window = deps.createWindow('float');
    float = window;
    window.on('closed', () => {
      if (float === window) float = null;
    });
    const position = floatPosition ?? floatDefaultPosition(deps.cursorWorkArea());
    floatPosition = position;
    window.setPosition(position.x, position.y);
    await window.loadURL(deps.pageUrl('float'));
    // 加载期间设置又关了、插件又关了：别让它冒出来。
    if (!floatWanted || !pluginLoaded || float !== window || window.isDestroyed()) return;
    window.showInactive();
  }

  async function setPluginLoaded(on: boolean): Promise<void> {
    if (pluginLoaded === on) return;
    pluginLoaded = on;
    if (disposed) return;
    if (!on) {
      // 插件关掉：小框开着就收起（草稿丢掉，存不进去了），悬浮按钮藏起来。
      if (alive(capture) && capture.isVisible()) hideCapture();
      if (alive(float)) float.hide();
      return;
    }
    if (floatWanted) await setFloatingButton(true);
  }

  function acceptEvent(event: unknown): boolean {
    if (!isRecord(event) || event['type'] !== QUICK_MEMO_STATE_EVENT) return false;
    const state = event['state'];
    if (!isRecord(state)) return false;
    const requestId = state['requestId'];
    if (typeof requestId !== 'string') return false;
    const waiter = waiters.get(requestId);
    if (waiter === undefined) {
      // 超时后才到的回话：没存成就删那次写的图；存成了图正被条目用着，留着。
      const paths = late.get(requestId);
      if (paths === undefined) return false;
      late.delete(requestId);
      if (state['ok'] !== true) {
        if (timedOut?.requestId === requestId) timedOut = null;
        void removeWritten(paths);
      }
      return true;
    }
    waiters.delete(requestId);
    clearTimeout(waiter.timer);
    waiter.resolve(state);
    return true;
  }

  function dispose(): void {
    disposed = true;
    for (const waiter of waiters.values()) {
      clearTimeout(waiter.timer);
      waiter.reject(new Error(NOT_ENABLED));
    }
    waiters.clear();
    if (alive(capture)) capture.destroy();
    if (alive(float)) float.destroy();
    capture = null;
    float = null;
    images = [];
  }

  return {
    open,
    setFloatingButton,
    setPinned,
    setPluginLoaded,
    handleInvoke,
    handleFloat,
    acceptEvent,
    dispose,
  };
}
