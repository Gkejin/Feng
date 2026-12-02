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

/** 第一次缩到托盘的提示记进设置，之后不再弹。 */
export const TRAY_HIDE_NOTICE_SETTING_KEY = 'tray.hideNoticeShown';
export const TRAY_HIDE_NOTICE_MESSAGE = '风在右下角继续运行，右键图标可以退出';

export interface TrayWindowCloseEvent {
  preventDefault(): void;
}

export interface TrayHideTarget {
  hide(): void;
}

export interface WindowCloseHandlers {
  /** 真在退出时返回 true：不再拦 close，让窗口真关。 */
  isQuitting: () => boolean;
  /** 只是藏进托盘时调用，基座和插件都不停。 */
  onHideToTray?: () => void;
}

/** 窗口 close：没在退出流程里就拦下、藏起来；正在退出就放行。 */
export function handleWindowClose(
  event: TrayWindowCloseEvent,
  window: TrayHideTarget,
  handlers: WindowCloseHandlers,
): void {
  if (handlers.isQuitting()) return;
  event.preventDefault();
  window.hide();
  handlers.onHideToTray?.();
}

export interface TrayHideNoticeDeps {
  /** 当前设置快照；标记为 true 时不再提示。 */
  settings: Readonly<Record<string, unknown>>;
  /** 把标记写进设置，下次启动还认得。 */
  setSetting: (key: string, value: boolean) => void;
  /** 系统通知出口。 */
  notify: (message: string) => void;
}

/** 第一次缩到右下角弹一次系统通知，之后看设置里的标记不再弹。 */
export function notifyTrayHideOnce(deps: TrayHideNoticeDeps): boolean {
  if (deps.settings[TRAY_HIDE_NOTICE_SETTING_KEY] === true) return false;
  deps.notify(TRAY_HIDE_NOTICE_MESSAGE);
  deps.setSetting(TRAY_HIDE_NOTICE_SETTING_KEY, true);
  return true;
}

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
    { label: '打开风', click: handlers.onShow },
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
