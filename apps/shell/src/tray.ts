import { join } from 'node:path';
import { Menu, nativeImage, Tray, type MenuItemConstructorOptions } from 'electron';
import type { StartMode } from '@feng/contracts';

/**
 * 托盘图标：tray.png 是 100% 缩放的 16 像素图，同目录带 @1.25x 到 @4x 后缀的是各缩放比例单独对齐过的图，Electron 读主图时一并读进来。
 * 由 scripts/build-icons.mjs 生成，为什么不用 ICO 写在那里。
 * https://www.electronjs.org/docs/latest/api/native-image
 * 编译后本文件在 dist/src/，图标在 assets/icons/，相对位置两级向上。
 */
export const TRAY_ICON_PATH = join(__dirname, '../../assets/icons/tray.png');
export const APP_ICON_PATH = join(__dirname, '../../assets/icons/app.ico');

export interface TrayHandlers {
  onShow: () => void;
  onQuit: () => void;
  /** 以指定档位重新启动应用（含回到正常启动）。 */
  onStartWith: (mode: StartMode) => void;
  /** 当前档位，用来给对应项打勾。 */
  currentMode?: StartMode;
}

/**
 * 菜单只留普通用户用得上的：打开主窗口、退出。
 * 「用上次能用的配置启动」「安全模式启动」不放：用户 2026-12-01 说这两项普通用户用不上；
 * 启动出错时应用自己退回上次能用的配置、界面顶上给提示。只有正处在非正常档时多一项「回到正常启动」，免得困在里面。
 */
export function buildTrayMenuTemplate(handlers: TrayHandlers): MenuItemConstructorOptions[] {
  const currentMode = handlers.currentMode ?? 'normal';
  return [
    { label: '打开主窗口', click: handlers.onShow },
    ...(currentMode === 'normal'
      ? []
      : [{ label: '回到正常启动', click: () => handlers.onStartWith('normal') }]),
    { type: 'separator' },
    { label: '退出', click: handlers.onQuit },
  ];
}

export function createTray(handlers: TrayHandlers): Tray {
  const icon = nativeImage.createFromPath(TRAY_ICON_PATH);
  if (icon.isEmpty()) {
    // 空图标在托盘里是一块看不见的空白，用户找不到入口；直接报错比悄悄放一个空位好查。
    throw new Error(`托盘图标读不出来：${TRAY_ICON_PATH}`);
  }
  const tray = new Tray(icon);
  tray.setToolTip('风');
  tray.setContextMenu(Menu.buildFromTemplate(buildTrayMenuTemplate(handlers)));
  tray.on('click', handlers.onShow);
  return tray;
}
