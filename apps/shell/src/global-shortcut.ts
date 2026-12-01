/**
 * 全局快捷键「随手问」：任何程序在前台时按 Ctrl+Shift+Space，把风的主窗口调到最前，
 * 并通知界面把光标放进输入框。注册失败（多半被别的程序占了）只记日志，不影响启动。
 */
import { app, globalShortcut } from 'electron';

export const QUICK_ASK_ACCELERATOR = 'Ctrl+Shift+Space';
export const FOCUS_COMPOSER_CHANNEL = 'host:focus-composer';

/** 本模块用到的窗口能力；BrowserWindow 天然满足。 */
export interface ShortcutWindow {
  isDestroyed(): boolean;
  isMinimized(): boolean;
  restore(): void;
  show(): void;
  focus(): void;
  webContents: { isDestroyed(): boolean; send(channel: string, ...args: unknown[]): void };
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
    return false;
  }
  if (!registered) {
    console.warn(`快捷键 ${QUICK_ASK_ACCELERATOR} 没注册上：可能被别的程序占用`);
    return false;
  }
  app.on('will-quit', () => {
    globalShortcut.unregisterAll();
  });
  return true;
}
