import { describe, expect, it, vi } from 'vitest';
import {
  buildTrayMenuTemplate,
  createShellQuitter,
  handleWindowClose,
  notifyTrayHideOnce,
  quitScopeOf,
  TRAY_HIDE_NOTICE_MESSAGE,
  TRAY_HIDE_NOTICE_SETTING_KEY,
  type ShellQuitTrigger,
  type TrayHandlers,
} from './tray';

vi.mock('electron', () => ({
  Menu: {},
  nativeImage: {},
  Tray: class {},
}));

interface TestMenuItem {
  label?: string;
  type?: string;
  click?: () => void;
}

const makeHandlers = (): TrayHandlers => ({
  onShow: vi.fn(),
  onCloseWindow: vi.fn(),
  onQuit: vi.fn(),
  onStartWith: vi.fn(),
});

describe('托盘菜单', () => {
  it('正常启动时只有打开风、关闭窗口和退出风三项', () => {
    const menu = buildTrayMenuTemplate(makeHandlers()) as TestMenuItem[];
    expect(menu.map((item) => item.label ?? item.type)).toEqual([
      '打开风',
      'separator',
      '关闭窗口',
      '退出风（含后台）',
    ]);
  });

  it.each(['last-good', 'safe'] as const)('处在 %s 档时多一项回到正常启动', (mode) => {
    const handlers = { ...makeHandlers(), currentMode: mode };
    const menu = buildTrayMenuTemplate(handlers) as TestMenuItem[];
    expect(menu.map((item) => item.label ?? item.type)).toEqual([
      '打开风',
      '回到正常启动',
      'separator',
      '关闭窗口',
      '退出风（含后台）',
    ]);
    menu[1]!.click?.();
    expect(handlers.onStartWith).toHaveBeenCalledWith('normal');
  });

  it('打开、关闭窗口、退出风各接各的回调', () => {
    const handlers = makeHandlers();
    const menu = buildTrayMenuTemplate(handlers) as TestMenuItem[];
    menu[0]!.click?.();
    menu[2]!.click?.();
    menu[3]!.click?.();
    expect(handlers.onShow).toHaveBeenCalledTimes(1);
    expect(handlers.onCloseWindow).toHaveBeenCalledTimes(1);
    expect(handlers.onQuit).toHaveBeenCalledTimes(1);
  });
});

/** 每一步都记进 calls，用来查先后：基座收手必须在关停之前。 */
const makeQuitter = (prepare: () => Promise<unknown> = () => Promise.resolve(undefined)) => {
  const calls: string[] = [];
  const prepareBaseShutdown = vi.fn(() => {
    calls.push('prepare');
    return prepare();
  });
  const stopBase = vi.fn(() => {
    calls.push('基座停');
  });
  const shutdownShell = vi.fn(() => {
    calls.push('关界面');
  });
  const quit = createShellQuitter({ prepareBaseShutdown, stopBase, shutdownShell });
  return { quit, calls, prepareBaseShutdown, stopBase, shutdownShell };
};

describe('托盘两项各退到哪一层', () => {
  it('点第一项只关界面：不喊基座收手，也不停基座', () => {
    const { quit, calls, prepareBaseShutdown, stopBase, shutdownShell } = makeQuitter();
    quit('close-window');
    expect(prepareBaseShutdown).not.toHaveBeenCalled();
    expect(stopBase).not.toHaveBeenCalled();
    expect(shutdownShell).toHaveBeenCalledTimes(1);
    expect(calls).toEqual(['关界面']);
  });

  it('点第二项：先喊基座收手，收到再停基座、关界面', async () => {
    const { quit, calls, prepareBaseShutdown, shutdownShell } = makeQuitter();
    quit('tray-quit');
    expect(prepareBaseShutdown).toHaveBeenCalledTimes(1);
    // 基座还没回话之前不许关停，否则在跑的轮次会被掐掉。
    expect(shutdownShell).not.toHaveBeenCalled();
    expect(calls).toEqual(['prepare']);
    await vi.waitFor(() => expect(shutdownShell).toHaveBeenCalledTimes(1));
    expect(calls).toEqual(['prepare', '基座停', '关界面']);
  });

  it('before-quit 默认不停基座', () => {
    const { quit, calls, prepareBaseShutdown, stopBase } = makeQuitter();
    expect(quitScopeOf('before-quit')).toBe('ui-only');
    quit('before-quit');
    expect(prepareBaseShutdown).not.toHaveBeenCalled();
    expect(stopBase).not.toHaveBeenCalled();
    expect(calls).toEqual(['关界面']);
  });

  it('关窗口、Alt+F4 只关界面；系统关机连基座一起退', () => {
    expect(quitScopeOf('close-window')).toBe('ui-only');
    expect(quitScopeOf('alt-f4')).toBe('ui-only');
    expect(quitScopeOf('session-end')).toBe('with-base');
    expect(quitScopeOf('tray-quit')).toBe('with-base');
  });

  it('基座没答应收手也照样关停', async () => {
    const shutdownShell = vi.fn();
    const warn = vi.fn();
    const quit = createShellQuitter({
      prepareBaseShutdown: () => Promise.reject(new Error('基座没连上')),
      shutdownShell,
      warn,
    });
    quit('tray-quit');
    await vi.waitFor(() => expect(shutdownShell).toHaveBeenCalledTimes(1));
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it('连点两下只走一趟，不会收手和关停交织', () => {
    const { quit, prepareBaseShutdown, shutdownShell } = makeQuitter();
    quit('close-window');
    quit('tray-quit');
    expect(prepareBaseShutdown).not.toHaveBeenCalled();
    expect(shutdownShell).toHaveBeenCalledTimes(1);
  });
});

describe('关窗口缩到右下角', () => {
  it('没在退出时拦下 close，只隐藏窗口，基座和插件不停', () => {
    const event = { preventDefault: vi.fn() };
    const window = { hide: vi.fn() };
    const onHideToTray = vi.fn();
    handleWindowClose(event, window, { isQuitting: () => false, onHideToTray });
    expect(event.preventDefault).toHaveBeenCalledTimes(1);
    expect(window.hide).toHaveBeenCalledTimes(1);
    expect(onHideToTray).toHaveBeenCalledTimes(1);
  });

  it('退出标记置上后 close 真关，不再拦', () => {
    const event = { preventDefault: vi.fn() };
    const window = { hide: vi.fn() };
    const onHideToTray = vi.fn();
    handleWindowClose(event, window, { isQuitting: () => true, onHideToTray });
    expect(event.preventDefault).not.toHaveBeenCalled();
    expect(window.hide).not.toHaveBeenCalled();
    expect(onHideToTray).not.toHaveBeenCalled();
  });

  it('第一次缩到托盘提示一次，设置记住后不再提示', () => {
    const settings: Record<string, unknown> = {};
    const notify = vi.fn();
    const setSetting = vi.fn((key: string, value: boolean) => {
      settings[key] = value;
    });
    expect(notifyTrayHideOnce({ settings, setSetting, notify })).toBe(true);
    expect(notify).toHaveBeenCalledExactlyOnceWith(TRAY_HIDE_NOTICE_MESSAGE);
    expect(setSetting).toHaveBeenCalledExactlyOnceWith(TRAY_HIDE_NOTICE_SETTING_KEY, true);

    notify.mockClear();
    setSetting.mockClear();
    expect(notifyTrayHideOnce({ settings, setSetting, notify })).toBe(false);
    expect(notify).not.toHaveBeenCalled();
    expect(setSetting).not.toHaveBeenCalled();
  });
});
