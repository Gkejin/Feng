/**
 * 全局快捷键「随手问」：任何程序在前台时按 Ctrl+Shift+Space，把风的主窗口调到最前，
 * 并通知界面把光标放进输入框。注册失败（多半被别的程序占了）只记日志，不影响启动。
 */
import { app, globalShortcut } from 'electron';

export const QUICK_ASK_ACCELERATOR = 'Ctrl+Shift+Space';
export const FOCUS_COMPOSER_CHANNEL = 'host:focus-composer';
export const SHORTCUT_STATUS_CHANNEL = 'host:shortcut-status';
/** 界面晚加载时主动来取：注册紧跟建窗，那时界面还没挂监听，推送会丢。 */
export const SHORTCUT_STATUS_GET_CHANNEL = 'host:shortcut-status:get';

export interface ShortcutStatus {
  readonly accelerator: string;
  readonly ok: boolean;
}

/** 最近一次注册结果；还没注册过是 null。 */
let lastStatus: ShortcutStatus | null = null;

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

/** 把注册结果推给主窗；窗口还没加载好或已销毁就跳过，照发 focus-composer 的方式走。 */
function pushShortcutStatus(getWindow: () => ShortcutWindow | null, ok: boolean): void {
  const status: ShortcutStatus = { accelerator: QUICK_ASK_ACCELERATOR, ok };
  // 先记下来：窗口还没加载好时推送发不出去，界面稍后自己来取。
  lastStatus = status;
  const window = getWindow();
  if (window === null || window.isDestroyed() || window.webContents.isDestroyed()) return;
  window.webContents.send(SHORTCUT_STATUS_CHANNEL, status);
}

/** 注册快捷键；返回是否注册成功。 */
export function installGlobalShortcut(getWindow: () => ShortcutWindow | null): boolean {
  let registered: boolean;
  try {
    registered = globalShortcut.register(QUICK_ASK_ACCELERATOR, () => {
      const window = getWindow();
      if (window === null || window.isDestroyed()) return;
      if (window.isMinimized()) window.restore();
      window.show();
      window.focus();
      if (!window.webContents.isDestroyed()) {
        window.webContents.send(FOCUS_COMPOSER_CHANNEL);
      }
    });
  } catch (error: unknown) {
    console.warn(`快捷键 ${QUICK_ASK_ACCELERATOR} 注册出错`, error);
    pushShortcutStatus(getWindow, false);
    return false;
  }
  if (!registered) {
    console.warn(`快捷键 ${QUICK_ASK_ACCELERATOR} 没注册上：可能被别的程序占用`);
    pushShortcutStatus(getWindow, false);
    return false;
  }
  app.on('will-quit', () => {
    globalShortcut.unregisterAll();
  });
  pushShortcutStatus(getWindow, true);
  return true;
}
