/**
 * 全局快捷键「随手问」：任何程序在前台时按设置里的快捷键，把风的主窗口调到最前，
 * 并通知界面把光标放进输入框。注册失败（多半被别的程序占了）只记日志，不影响启动。
 * 开机只起后台时没有窗口：按下先现建一扇（复用托盘那条建窗路径），页面加载完再聚焦输入框。
 */
import { app, globalShortcut } from 'electron';

export const FOCUS_COMPOSER_CHANNEL = 'host:focus-composer';
export const SHORTCUT_STATUS_CHANNEL = 'host:shortcut-status';
/** 界面晚加载时主动来取：注册可能早于建窗，那时界面还没挂监听，推送会丢。 */
export const SHORTCUT_STATUS_GET_CHANNEL = 'host:shortcut-status:get';

export interface ShortcutStatus {
  readonly accelerator: string;
  readonly ok: boolean;
}

/** 最近一次注册结果；还没注册过是 null。 */
let lastStatus: ShortcutStatus | null = null;
/** 当前已注册的键，改键时先注销它；还没注册过是 null。 */
let currentAccelerator: string | null = null;
/** 启动时记下取窗/建窗能力，改键沿用同一套推送通道。 */
let currentHost: ShortcutWindowHost = {
  getWindow: () => null,
  ensureWindow: () => Promise.resolve(null),
};

export function lastShortcutStatus(): ShortcutStatus | null {
  return lastStatus;
}

/** 本模块用到的窗口能力；BrowserWindow 天然满足。 */
export interface ShortcutWindow {
  isDestroyed(): boolean;
  isMinimized(): boolean;
  restore(): void;
  show(): void;
  focus(): void;
  webContents: { isDestroyed(): boolean; send(channel: string, ...args: unknown[]): void };
}

/** 主进程交给快捷键的窗口能力：取当前窗，没有就现建并等页面加载完。 */
export interface ShortcutWindowHost {
  getWindow(): ShortcutWindow | null;
  ensureWindow(): Promise<ShortcutWindow | null>;
}

/** 把注册结果推给主窗；窗口还没加载好或已销毁就跳过，照发 focus-composer 的方式走。 */
function pushShortcutStatus(host: ShortcutWindowHost, accelerator: string, ok: boolean): void {
  const status: ShortcutStatus = { accelerator, ok };
  // 先记下来：窗口还没加载好时推送发不出去，界面稍后自己来取。
  lastStatus = status;
  const window = host.getWindow();
  if (window === null || window.isDestroyed() || window.webContents.isDestroyed()) return;
  window.webContents.send(SHORTCUT_STATUS_CHANNEL, status);
}

/** 有窗口就显示、聚焦并把光标送进随手问输入框。 */
function focusComposer(window: ShortcutWindow): void {
  if (window.isMinimized()) window.restore();
  window.show();
  window.focus();
  if (!window.webContents.isDestroyed()) {
    window.webContents.send(FOCUS_COMPOSER_CHANNEL);
  }
}

/** 真正注册一个键，返回是否成功；推送交给调用方。 */
function register(host: ShortcutWindowHost, accelerator: string): boolean {
  let registered: boolean;
  try {
    registered = globalShortcut.register(accelerator, () => {
      void (async () => {
        const existing = host.getWindow();
        if (existing !== null && !existing.isDestroyed()) {
          focusComposer(existing);
          return;
        }
        // 开机只起后台时还没有窗口：复用托盘那条建窗路径，等页面加载完再聚焦。
        const window = await host.ensureWindow();
        if (window === null || window.isDestroyed()) return;
        focusComposer(window);
      })();
    });
  } catch (error: unknown) {
    console.warn(`快捷键 ${accelerator} 注册出错`, error);
    return false;
  }
  if (!registered) {
    console.warn(`快捷键 ${accelerator} 没注册上：可能被别的程序占用`);
    return false;
  }
  return true;
}

/** 启动时按设置里的键注册快捷键；返回是否注册成功。 */
export function installGlobalShortcut(host: ShortcutWindowHost, accelerator: string): boolean {
  currentHost = host;
  const ok = register(host, accelerator);
  if (ok) {
    currentAccelerator = accelerator;
    app.on('will-quit', () => {
      globalShortcut.unregisterAll();
    });
  }
  pushShortcutStatus(host, accelerator, ok);
  return ok;
}

/** 设置里改了快捷键：先注销旧键再注册新键；新键被占就退回旧键并推 ok:false。 */
export function updateQuickAskShortcut(accelerator: string): boolean {
  const host = currentHost;
  const old = currentAccelerator;
  if (old !== null) {
    try {
      globalShortcut.unregister(old);
    } catch (error: unknown) {
      console.warn(`快捷键 ${old} 注销出错`, error);
    }
  }
  const ok = register(host, accelerator);
  if (ok) {
    currentAccelerator = accelerator;
    pushShortcutStatus(host, accelerator, true);
    return true;
  }
  // 新键没占上：旧键能退回就退回，状态按新键失败记。
  if (old !== null && register(host, old)) {
    currentAccelerator = old;
  } else {
    currentAccelerator = null;
  }
  pushShortcutStatus(host, accelerator, false);
  return false;
}
