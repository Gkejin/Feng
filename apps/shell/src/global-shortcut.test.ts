// 覆盖：外壳全局快捷键「随手问」
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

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

/** 外面可能设了这两个变量（在 e2e 里跑单测时）：用例跑完还原，别带进后面的用例。 */
const savedNoShortcut = process.env['FENG_E2E_NO_SHORTCUT'];
const savedShortcut = process.env['FENG_E2E_SHORTCUT'];

function restoreEnv(name: string, saved: string | undefined): void {
  if (saved === undefined) delete process.env[name];
  else process.env[name] = saved;
}

afterEach(() => {
  restoreEnv('FENG_E2E_NO_SHORTCUT', savedNoShortcut);
  restoreEnv('FENG_E2E_SHORTCUT', savedShortcut);
});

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

type FakeWindow = ReturnType<typeof fakeWindow>;

function fakeHost(
  getWindow: () => FakeWindow | null,
  ensureWindow: () => Promise<FakeWindow | null> = () => Promise.resolve(null),
) {
  return { getWindow, ensureWindow };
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
    expect(
      installGlobalShortcut(
        fakeHost(() => window),
        HOTKEY,
      ),
    ).toBe(true);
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

  it('没有窗口时按下会现建窗口，加载完再发聚焦事件', async () => {
    register.mockReturnValue(true);
    const created = fakeWindow();
    let loaded = false;
    const ensureWindow = vi.fn(async () => {
      // 模拟 createWindow 等页面加载：让出一个微任务后窗口才算加载完。
      await Promise.resolve();
      loaded = true;
      return created;
    });
    installGlobalShortcut(
      fakeHost(() => null, ensureWindow),
      HOTKEY,
    );
    register.mock.calls[0]?.[1]();
    expect(ensureWindow).toHaveBeenCalledTimes(1);
    await vi.waitFor(() => {
      expect(created.webContents.send).toHaveBeenCalledWith(FOCUS_COMPOSER_CHANNEL);
    });
    expect(loaded).toBe(true);
    expect(created.show).toHaveBeenCalled();
    expect(created.focus).toHaveBeenCalled();
  });

  it('有窗口时按下直接聚焦，不重复建窗', () => {
    register.mockReturnValue(true);
    const window = fakeWindow();
    const ensureWindow = vi.fn(() => Promise.resolve(window));
    installGlobalShortcut(
      fakeHost(() => window, ensureWindow),
      HOTKEY,
    );
    register.mock.calls[0]?.[1]();
    expect(ensureWindow).not.toHaveBeenCalled();
    expect(window.show).toHaveBeenCalled();
    expect(window.focus).toHaveBeenCalled();
    expect(window.webContents.send).toHaveBeenCalledWith(FOCUS_COMPOSER_CHANNEL);
  });

  it('改键先注销旧键再注册新键，并推新键成功', () => {
    register.mockReturnValue(true);
    const window = fakeWindow();
    installGlobalShortcut(
      fakeHost(() => window),
      HOTKEY,
    );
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
    installGlobalShortcut(
      fakeHost(() => window),
      HOTKEY,
    );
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

  it('窗口不存在又建不出来时按下不报错', () => {
    register.mockReturnValue(true);
    installGlobalShortcut(
      fakeHost(() => null),
      HOTKEY,
    );
    expect(() => register.mock.calls[0]?.[1]()).not.toThrow();
  });

  it('退出时注销全部快捷键', () => {
    register.mockReturnValue(true);
    installGlobalShortcut(
      fakeHost(() => null),
      HOTKEY,
    );
    appListeners.get('will-quit')?.();
    expect(unregisterAll).toHaveBeenCalled();
  });

  it('注册失败只返回 false，不抛，并发一次失败 status', () => {
    register.mockReturnValue(false);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const window = fakeWindow();
    expect(() =>
      installGlobalShortcut(
        fakeHost(() => window),
        HOTKEY,
      ),
    ).not.toThrow();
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
    expect(
      installGlobalShortcut(
        fakeHost(() => null),
        HOTKEY,
      ),
    ).toBe(false);
    // 窗口都没建，推送发不出去，但结果要留给界面来取。
    expect(lastShortcutStatus()).toEqual({ accelerator: HOTKEY, ok: false });
    warn.mockRestore();
  });

  it('e2e 闸开着时不注册，界面拿到的状态仍是正常；FENG_E2E_SHORTCUT=1 顶掉闸照旧注册', () => {
    // 闸开着：就算真去注册会失败，也不该碰 globalShortcut。
    process.env['FENG_E2E_NO_SHORTCUT'] = '1';
    register.mockReturnValue(false);
    const window = fakeWindow();
    expect(
      installGlobalShortcut(
        fakeHost(() => window),
        HOTKEY,
      ),
    ).toBe(true);
    expect(register).not.toHaveBeenCalled();
    // 状态带 skipped:true：界面照常按「正常」显示，数据上看得出来这个键没真占住。
    expect(lastShortcutStatus()).toEqual({ accelerator: HOTKEY, ok: true, skipped: true });
    // 界面照常收到「正常」，也就是不弹「被别的软件占用」提示条。
    expect(window.webContents.send).toHaveBeenCalledWith(SHORTCUT_STATUS_CHANNEL, {
      accelerator: HOTKEY,
      ok: true,
      skipped: true,
    });

    // 专门测快捷键的那套顶掉闸：照旧真注册。
    process.env['FENG_E2E_SHORTCUT'] = '1';
    register.mockReturnValue(true);
    expect(
      installGlobalShortcut(
        fakeHost(() => window),
        HOTKEY,
      ),
    ).toBe(true);
    expect(register).toHaveBeenCalledWith(HOTKEY, expect.any(Function));
  });

  it('闸开着时改键也不碰 globalShortcut，状态照样带 skipped；真注册的状态不带 skipped', () => {
    process.env['FENG_E2E_NO_SHORTCUT'] = '1';
    const window = fakeWindow();
    installGlobalShortcut(
      fakeHost(() => window),
      HOTKEY,
    );
    unregister.mockClear();
    register.mockClear();
    expect(updateQuickAskShortcut(OTHER)).toBe(true);
    expect(unregister).not.toHaveBeenCalled();
    expect(register).not.toHaveBeenCalled();
    expect(lastShortcutStatus()).toEqual({ accelerator: OTHER, ok: true, skipped: true });

    // 顶掉闸真注册：状态不带 skipped。
    process.env['FENG_E2E_SHORTCUT'] = '1';
    register.mockReturnValue(true);
    expect(updateQuickAskShortcut(HOTKEY)).toBe(true);
    expect(lastShortcutStatus()).toEqual({ accelerator: HOTKEY, ok: true });
  });
});

describe('全局快捷键随手记', () => {
  beforeEach(() => {
    register.mockReset();
    unregister.mockReset();
    delete process.env['FENG_E2E_NO_SHORTCUT'];
    delete process.env['FENG_E2E_SHORTCUT'];
  });

  it('按设置注册，按下呼出速记框，状态推给主窗', async () => {
    const {
      installQuickMemoShortcut,
      lastQuickMemoShortcutStatus,
      QUICK_MEMO_SHORTCUT_STATUS_CHANNEL,
    } = await import('./global-shortcut');
    register.mockReturnValue(true);
    const onPress = vi.fn();
    const window = fakeWindow();
    expect(installQuickMemoShortcut({ onPress, getWindow: () => window }, 'Alt+Shift+N')).toBe(
      true,
    );
    expect(register).toHaveBeenCalledWith('Alt+Shift+N', expect.any(Function));
    register.mock.calls[0]![1]();
    expect(onPress).toHaveBeenCalledTimes(1);
    expect(lastQuickMemoShortcutStatus()).toEqual({ accelerator: 'Alt+Shift+N', ok: true });
    expect(window.webContents.send).toHaveBeenCalledWith(QUICK_MEMO_SHORTCUT_STATUS_CHANNEL, {
      accelerator: 'Alt+Shift+N',
      ok: true,
    });
  });

  it('随手记插件关掉就放掉键，关着时改键只记不占，装回来按最新的键重新占', async () => {
    const { updateQuickMemoShortcut, setQuickMemoShortcutActive, lastQuickMemoShortcutStatus } =
      await import('./global-shortcut');
    register.mockReturnValue(true);
    updateQuickMemoShortcut('Alt+Shift+N');
    register.mockClear();
    expect(setQuickMemoShortcutActive(false)).toBe(true);
    expect(unregister).toHaveBeenCalledWith('Alt+Shift+N');
    expect(updateQuickMemoShortcut('Alt+Shift+K')).toBe(true);
    expect(register).not.toHaveBeenCalled();
    expect(lastQuickMemoShortcutStatus()).toEqual({ accelerator: 'Alt+Shift+K', ok: true });
    expect(setQuickMemoShortcutActive(true)).toBe(true);
    expect(register).toHaveBeenCalledWith('Alt+Shift+K', expect.any(Function));
    // 没变就什么都不做。
    register.mockClear();
    expect(setQuickMemoShortcutActive(true)).toBe(true);
    expect(register).not.toHaveBeenCalled();
  });

  it('同一个键再设一遍不重复注册；清空就放掉键', async () => {
    const { updateQuickMemoShortcut, lastQuickMemoShortcutStatus } =
      await import('./global-shortcut');
    register.mockReturnValue(true);
    updateQuickMemoShortcut('Alt+Shift+M');
    register.mockClear();
    expect(updateQuickMemoShortcut('Alt+Shift+M')).toBe(true);
    expect(register).not.toHaveBeenCalled();
    expect(updateQuickMemoShortcut('')).toBe(true);
    expect(unregister).toHaveBeenCalledWith('Alt+Shift+M');
    expect(lastQuickMemoShortcutStatus()).toEqual({ accelerator: '', ok: true });
  });

  it('新键被占就退回旧键，状态按新键失败记；注册抛错也不外溢', async () => {
    const { updateQuickMemoShortcut, lastQuickMemoShortcutStatus } =
      await import('./global-shortcut');
    register.mockReturnValue(true);
    updateQuickMemoShortcut('Alt+Shift+K');
    register.mockReset();
    register.mockImplementation((accelerator) => accelerator === 'Alt+Shift+K');
    expect(updateQuickMemoShortcut('Alt+Shift+J')).toBe(false);
    expect(lastQuickMemoShortcutStatus()).toEqual({ accelerator: 'Alt+Shift+J', ok: false });
    expect(register).toHaveBeenLastCalledWith('Alt+Shift+K', expect.any(Function));
    register.mockImplementation(() => {
      throw new Error('坏键');
    });
    expect(updateQuickMemoShortcut('坏')).toBe(false);
  });

  it('和随手问同一个键算被占，不去抢', async () => {
    const { installGlobalShortcut, updateQuickMemoShortcut, lastQuickMemoShortcutStatus } =
      await import('./global-shortcut');
    register.mockReturnValue(true);
    updateQuickMemoShortcut('');
    installGlobalShortcut(
      { getWindow: () => null, ensureWindow: () => Promise.resolve(null) },
      'Alt+Q',
    );
    register.mockClear();
    expect(updateQuickMemoShortcut('Alt+Q')).toBe(false);
    expect(register).not.toHaveBeenCalled();
    expect(lastQuickMemoShortcutStatus()).toEqual({ accelerator: 'Alt+Q', ok: false });
  });

  it('e2e 闸开着时不注册，状态带 skipped', async () => {
    const { updateQuickMemoShortcut, lastQuickMemoShortcutStatus } =
      await import('./global-shortcut');
    process.env['FENG_E2E_NO_SHORTCUT'] = '1';
    register.mockClear();
    expect(updateQuickMemoShortcut('Alt+Shift+N')).toBe(true);
    expect(register).not.toHaveBeenCalled();
    expect(lastQuickMemoShortcutStatus()).toEqual({
      accelerator: 'Alt+Shift+N',
      ok: true,
      skipped: true,
    });
  });
});

describe('快捷键开关和设置页录键', () => {
  const host = { getWindow: () => null, ensureWindow: () => Promise.resolve(null) };
  const memoHost = { onPress: () => undefined, getWindow: () => null };

  beforeEach(async () => {
    const { resetShortcutStateForTest } = await import('./global-shortcut');
    resetShortcutStateForTest();
    register.mockReset();
    unregister.mockReset();
    register.mockReturnValue(true);
    delete process.env['FENG_E2E_NO_SHORTCUT'];
    delete process.env['FENG_E2E_SHORTCUT'];
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('随手问开关关着启动：不占键，状态按没冲突报；打开后按设置的键占上', async () => {
    const {
      installGlobalShortcut,
      setQuickAskShortcutEnabled,
      activeQuickAskAccelerator,
      lastShortcutStatus,
    } = await import('./global-shortcut');
    setQuickAskShortcutEnabled(false);
    expect(installGlobalShortcut(host, HOTKEY)).toBe(true);
    expect(register).not.toHaveBeenCalled();
    expect(lastShortcutStatus()).toEqual({ accelerator: HOTKEY, ok: true });
    expect(activeQuickAskAccelerator()).toBe('');
    expect(setQuickAskShortcutEnabled(true)).toBe(true);
    expect(register).toHaveBeenCalledWith(HOTKEY, expect.any(Function));
    expect(activeQuickAskAccelerator()).toBe(HOTKEY);
  });

  it('随手问开着时关掉：放掉键；关着时改键只记不占，打开按新键占', async () => {
    const { installGlobalShortcut, setQuickAskShortcutEnabled, updateQuickAskShortcut } =
      await import('./global-shortcut');
    installGlobalShortcut(host, HOTKEY);
    setQuickAskShortcutEnabled(false);
    expect(unregister).toHaveBeenCalledWith(HOTKEY);
    register.mockClear();
    expect(updateQuickAskShortcut(OTHER)).toBe(true);
    expect(register).not.toHaveBeenCalled();
    setQuickAskShortcutEnabled(true);
    expect(register).toHaveBeenCalledWith(OTHER, expect.any(Function));
  });

  it('随手记开关：关掉放掉键、托盘不再显示键位，打开重新占', async () => {
    const { installQuickMemoShortcut, setQuickMemoShortcutEnabled, activeQuickMemoAccelerator } =
      await import('./global-shortcut');
    installQuickMemoShortcut(memoHost, 'Alt+Shift+N');
    expect(activeQuickMemoAccelerator()).toBe('Alt+Shift+N');
    setQuickMemoShortcutEnabled(false);
    expect(unregister).toHaveBeenCalledWith('Alt+Shift+N');
    expect(activeQuickMemoAccelerator()).toBe('');
    register.mockClear();
    setQuickMemoShortcutEnabled(true);
    expect(register).toHaveBeenCalledWith('Alt+Shift+N', expect.any(Function));
    expect(activeQuickMemoAccelerator()).toBe('Alt+Shift+N');
  });

  it('录键：开始时两个键都放掉，录键中改键只记不占，录完按最新的键占回来', async () => {
    const {
      installGlobalShortcut,
      installQuickMemoShortcut,
      setShortcutRecording,
      updateQuickAskShortcut,
    } = await import('./global-shortcut');
    installGlobalShortcut(host, HOTKEY);
    installQuickMemoShortcut(memoHost, 'Alt+Shift+N');
    setShortcutRecording(true);
    expect(unregister).toHaveBeenCalledWith(HOTKEY);
    expect(unregister).toHaveBeenCalledWith('Alt+Shift+N');
    register.mockClear();
    updateQuickAskShortcut(OTHER);
    expect(register).not.toHaveBeenCalled();
    setShortcutRecording(false);
    expect(register).toHaveBeenCalledWith(OTHER, expect.any(Function));
    expect(register).toHaveBeenCalledWith('Alt+Shift+N', expect.any(Function));
  });

  it('录键：界面一直没说录完，到点自己把键占回来', async () => {
    vi.useFakeTimers();
    const { installGlobalShortcut, setShortcutRecording, RECORDING_PAUSE_LIMIT_MS } =
      await import('./global-shortcut');
    installGlobalShortcut(host, HOTKEY);
    setShortcutRecording(true);
    register.mockClear();
    vi.advanceTimersByTime(RECORDING_PAUSE_LIMIT_MS - 1);
    expect(register).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(register).toHaveBeenCalledWith(HOTKEY, expect.any(Function));
  });

  it('录键：随手问开关关着，录完也不去占它', async () => {
    const { installGlobalShortcut, setQuickAskShortcutEnabled, setShortcutRecording } =
      await import('./global-shortcut');
    installGlobalShortcut(host, HOTKEY);
    setQuickAskShortcutEnabled(false);
    setShortcutRecording(true);
    register.mockClear();
    setShortcutRecording(false);
    expect(register).not.toHaveBeenCalled();
  });
});
