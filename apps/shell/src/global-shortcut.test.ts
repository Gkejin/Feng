// 覆盖：外壳全局快捷键「随手问」
import { beforeEach, describe, expect, it, vi } from 'vitest';

type Listener = (...args: never[]) => void;
const appListeners = new Map<string, Listener>();
const register = vi.fn<(accelerator: string, callback: () => void) => boolean>();
const unregister = vi.fn<(accelerator: string) => void>();
const unregisterAll = vi.fn();

vi.mock('electron', () => ({
  app: {
    on: (name: string, listener: Listener) => {
      appListeners.set(name, listener);
    },
  },
  globalShortcut: {
    register: (accelerator: string, callback: () => void) => register(accelerator, callback),
    unregister: (accelerator: string) => unregister(accelerator),
    unregisterAll: () => {
      unregisterAll();
    },
  },
}));

import {
  FOCUS_COMPOSER_CHANNEL,
  installGlobalShortcut,
  lastShortcutStatus,
  SHORTCUT_STATUS_CHANNEL,
  updateQuickAskShortcut,
} from './global-shortcut';

const HOTKEY = 'CommandOrControl+Shift+Space';
const OTHER = 'Alt+Q';

function fakeWindow(minimized = false) {
  return {
    isDestroyed: () => false,
    isMinimized: () => minimized,
    restore: vi.fn(),
    show: vi.fn(),
    focus: vi.fn(),
    webContents: { isDestroyed: () => false, send: vi.fn() },
  };
}

describe('全局快捷键随手问', () => {
  beforeEach(() => {
    appListeners.clear();
    register.mockReset();
    unregister.mockReset();
    unregisterAll.mockReset();
  });

  it('还没注册过时取结果是 null', () => {
    expect(lastShortcutStatus()).toBeNull();
  });

  it('按设置值注册，按下后窗口显示聚焦并发事件', () => {
    register.mockReturnValue(true);
    const window = fakeWindow(true);
    expect(installGlobalShortcut(() => window, HOTKEY)).toBe(true);
    expect(lastShortcutStatus()).toEqual({ accelerator: HOTKEY, ok: true });
    expect(window.webContents.send).toHaveBeenCalledTimes(1);
    expect(window.webContents.send).toHaveBeenCalledWith(SHORTCUT_STATUS_CHANNEL, {
      accelerator: HOTKEY,
      ok: true,
    });
    expect(register).toHaveBeenCalledWith(HOTKEY, expect.any(Function));
    register.mock.calls[0]?.[1]();
    expect(window.restore).toHaveBeenCalled();
    expect(window.show).toHaveBeenCalled();
    expect(window.focus).toHaveBeenCalled();
    expect(window.webContents.send).toHaveBeenCalledWith(FOCUS_COMPOSER_CHANNEL);
  });

  it('改键先注销旧键再注册新键，并推新键成功', () => {
    register.mockReturnValue(true);
    const window = fakeWindow();
    installGlobalShortcut(() => window, HOTKEY);
    unregister.mockClear();
    register.mockClear();
    expect(updateQuickAskShortcut(OTHER)).toBe(true);
    expect(unregister).toHaveBeenCalledWith(HOTKEY);
    expect(register).toHaveBeenCalledWith(OTHER, expect.any(Function));
    expect(lastShortcutStatus()).toEqual({ accelerator: OTHER, ok: true });
    expect(window.webContents.send).toHaveBeenCalledWith(SHORTCUT_STATUS_CHANNEL, {
      accelerator: OTHER,
      ok: true,
    });
  });

  it('新键被占就退回旧键并推 ok:false', () => {
    register.mockImplementation((accelerator) => accelerator !== OTHER);
    const window = fakeWindow();
    installGlobalShortcut(() => window, HOTKEY);
    unregister.mockClear();
    register.mockClear();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    expect(updateQuickAskShortcut(OTHER)).toBe(false);
    expect(unregister).toHaveBeenCalledWith(HOTKEY);
    expect(register).toHaveBeenCalledWith(OTHER, expect.any(Function));
    expect(register).toHaveBeenCalledWith(HOTKEY, expect.any(Function));
    expect(lastShortcutStatus()).toEqual({ accelerator: OTHER, ok: false });
    expect(window.webContents.send).toHaveBeenCalledWith(SHORTCUT_STATUS_CHANNEL, {
      accelerator: OTHER,
      ok: false,
    });
    warn.mockRestore();
  });

  it('窗口不存在时按下不报错', () => {
    register.mockReturnValue(true);
    installGlobalShortcut(() => null, HOTKEY);
    expect(() => register.mock.calls[0]?.[1]()).not.toThrow();
  });

  it('退出时注销全部快捷键', () => {
    register.mockReturnValue(true);
    installGlobalShortcut(() => null, HOTKEY);
    appListeners.get('will-quit')?.();
    expect(unregisterAll).toHaveBeenCalled();
  });

  it('注册失败只返回 false，不抛，并发一次失败 status', () => {
    register.mockReturnValue(false);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const window = fakeWindow();
    expect(() => installGlobalShortcut(() => window, HOTKEY)).not.toThrow();
    expect(window.webContents.send).toHaveBeenCalledTimes(1);
    expect(window.webContents.send).toHaveBeenCalledWith(SHORTCUT_STATUS_CHANNEL, {
      accelerator: HOTKEY,
      ok: false,
    });
    expect(lastShortcutStatus()).toEqual({ accelerator: HOTKEY, ok: false });
    warn.mockRestore();
  });

  it('注册抛错也不外溢', () => {
    register.mockImplementation(() => {
      throw new Error('boom');
    });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    expect(installGlobalShortcut(() => null, HOTKEY)).toBe(false);
    // 窗口都没建，推送发不出去，但结果要留给界面来取。
    expect(lastShortcutStatus()).toEqual({ accelerator: HOTKEY, ok: false });
    warn.mockRestore();
  });
});
