import { describe, expect, it, vi } from 'vitest';
import {
  buildTrayMenuTemplate,
  handleWindowClose,
  notifyTrayHideOnce,
  TRAY_HIDE_NOTICE_MESSAGE,
  TRAY_HIDE_NOTICE_SETTING_KEY,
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
  onQuit: vi.fn(),
  onStartWith: vi.fn(),
});

describe('托盘菜单', () => {
  it('正常启动时只有打开风和退出，两项都在', () => {
    const menu = buildTrayMenuTemplate(makeHandlers()) as TestMenuItem[];
    expect(menu.map((item) => item.label ?? item.type)).toEqual([
      '打开风',
      'separator',
      '退出',
    ]);
    expect(menu.some((item) => item.label === '打开风')).toBe(true);
    expect(menu.some((item) => item.label === '退出')).toBe(true);
  });

  it.each(['last-good', 'safe'] as const)('处在 %s 档时多一项回到正常启动', (mode) => {
    const handlers = { ...makeHandlers(), currentMode: mode };
    const menu = buildTrayMenuTemplate(handlers) as TestMenuItem[];
    expect(menu.map((item) => item.label ?? item.type)).toEqual([
      '打开风',
      '回到正常启动',
      'separator',
      '退出',
    ]);
    menu[1]!.click?.();
    expect(handlers.onStartWith).toHaveBeenCalledWith('normal');
  });

  it('打开和退出回调不变', () => {
    const handlers = makeHandlers();
    const menu = buildTrayMenuTemplate(handlers) as TestMenuItem[];
    menu[0]!.click?.();
    menu[2]!.click?.();
    expect(handlers.onShow).toHaveBeenCalledTimes(1);
    expect(handlers.onQuit).toHaveBeenCalledTimes(1);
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
