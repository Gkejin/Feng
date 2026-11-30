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
  checked?: boolean;
  disabled?: boolean;
  click?: () => void;
}

const makeHandlers = (): TrayHandlers => ({
  onShow: vi.fn(),
  onQuit: vi.fn(),
  onStartWith: vi.fn(),
});

describe('托盘菜单', () => {
  it('保留打开主窗口与退出，并在固定位置插入三档单项', () => {
    const menu = buildTrayMenuTemplate(makeHandlers()) as TestMenuItem[];

    expect(menu.map((item) => item.label ?? item.type)).toEqual([
      '打开主窗口',
      'separator',
      '正常启动',
      '用上次能用的配置启动',
      '安全模式启动',
      'separator',
      '退出',
    ]);
    expect(menu.slice(2, 5).every((item) => item.type === 'radio' && item.disabled !== true)).toBe(
      true,
    );
  });

  it.each([
    ['normal', '正常启动'],
    ['last-good', '用上次能用的配置启动'],
    ['safe', '安全模式启动'],
  ] as const)('当前档位为 %s 时只勾选「%s」', (mode, label) => {
    const handlers = { ...makeHandlers(), currentMode: mode };
    const menu = buildTrayMenuTemplate(handlers) as TestMenuItem[];

    for (const item of menu.slice(2, 5)) {
      expect(item.checked).toBe(item.label === label);
    }
  });

  it('点击三项分别带对应档位，原有两项回调不变', () => {
    const handlers = makeHandlers();
    const menu = buildTrayMenuTemplate(handlers) as TestMenuItem[];

    menu[0]!.click?.();
    menu[2]!.click?.();
    menu[3]!.click?.();
    menu[4]!.click?.();
    menu[6]!.click?.();

    expect(handlers.onShow).toHaveBeenCalledTimes(1);
    expect(handlers.onStartWith).toHaveBeenNthCalledWith(1, 'normal');
    expect(handlers.onStartWith).toHaveBeenNthCalledWith(2, 'last-good');
    expect(handlers.onStartWith).toHaveBeenNthCalledWith(3, 'safe');
    expect(handlers.onQuit).toHaveBeenCalledTimes(1);
  });
});
