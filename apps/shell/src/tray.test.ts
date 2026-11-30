import { describe, expect, it, vi } from 'vitest';
import { buildTrayMenuTemplate, type TrayHandlers } from './tray';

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
  it('正常启动时只有打开主窗口和退出，不放启动方式选项', () => {
    const menu = buildTrayMenuTemplate(makeHandlers()) as TestMenuItem[];
    expect(menu.map((item) => item.label ?? item.type)).toEqual([
      '打开主窗口',
      'separator',
      '退出',
    ]);
  });

  it.each(['last-good', 'safe'] as const)('处在 %s 档时多一项回到正常启动', (mode) => {
    const handlers = { ...makeHandlers(), currentMode: mode };
    const menu = buildTrayMenuTemplate(handlers) as TestMenuItem[];
    expect(menu.map((item) => item.label ?? item.type)).toEqual([
      '打开主窗口',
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
