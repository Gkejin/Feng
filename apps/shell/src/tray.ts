import { join } from 'node:path';
import { app, Menu, nativeImage, Tray, type MenuItemConstructorOptions } from 'electron';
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
  /** 只关界面：窗口和界面进程退掉，基座留着继续跑。 */
  onCloseWindow: () => void;
  /** 彻底退出（含后台）：先让基座收手，再连基座一起退。 */
  onQuit: () => void;
  /** 以指定档位重新启动应用（含回到正常启动）。 */
  onStartWith: (mode: StartMode) => void;
  /** 当前档位，用来给对应项打勾。 */
  currentMode?: StartMode;
  /** 呼出随手记速记小窗；不给就不出这一项。 */
  onQuickMemo?: () => void;
  /** 随手记插件开着没有：关着时这一项置灰，写明插件没开。不给当开着。 */
  quickMemoEnabled?: boolean;
}

/**
 * 菜单只留普通用户用得上的：打开主窗口、随手记、关闭窗口、彻底退出（含后台）。
 * 「用上次能用的配置启动」「安全模式启动」不放入托盘菜单，避免给普通用户增加干扰；
 * 启动出错时应用自己退回上次能用的配置、界面顶上给提示。只有正处在非正常档时多一项「回到正常启动」，免得困在里面。
 */
export function buildTrayMenuTemplate(handlers: TrayHandlers): MenuItemConstructorOptions[] {
  const currentMode = handlers.currentMode ?? 'normal';
  return [
    { label: '打开风', click: handlers.onShow },
    // 随手记：不开主窗口，直接弹速记小窗记一笔。
    ...(handlers.onQuickMemo === undefined
      ? []
      : handlers.quickMemoEnabled === false
        ? [{ label: '随手记（插件没开）', enabled: false }]
        : [{ label: '随手记', click: handlers.onQuickMemo }]),
    ...(currentMode === 'normal'
      ? []
      : [{ label: '回到正常启动', click: () => handlers.onStartWith('normal') }]),
    { type: 'separator' },
    // 两项分开：关窗口只退界面，基座留着继续干活；要连基座一起退点下面这项，先收手再关。
    { label: '关闭窗口', click: handlers.onCloseWindow },
    { label: '彻底退出（含后台）', click: handlers.onQuit },
  ];
}

/** 哪个出口退到哪一层。 */
export type ShellQuitTrigger =
  'close-window' | 'alt-f4' | 'before-quit' | 'tray-quit' | 'session-end';

export type ShellQuitScope = 'ui-only' | 'with-base';

/**
 * 关窗口、Alt+F4、before-quit（app.quit()、换版本交接）只退界面：基座留着继续跑，下次打开风直接连上；
 * 托盘「彻底退出（含后台）」和系统关机、注销要连基座一起退，先让基座把手里的话收干净。
 */
export function quitScopeOf(trigger: ShellQuitTrigger): ShellQuitScope {
  return trigger === 'tray-quit' || trigger === 'session-end' ? 'with-base' : 'ui-only';
}

export interface ShellQuitDeps {
  /** 让基座收手：带口令的 POST /shutdown/prepare，喊它停派新活、等在跑的轮次落盘。 */
  prepareBaseShutdown: () => Promise<unknown>;
  /** 停监管、收掉基座；只有「含后台」时调。 */
  stopBase?: () => Promise<unknown> | void;
  /** 现有优雅关停：清托盘、断管道、收锁，最后 app.quit()。 */
  shutdownShell: () => void;
  /** 基座没答应收手时记一笔，不拦关停。 */
  warn?: (message: string, error: unknown) => void;
  /** 整体兜底到点就强退进程，默认 app.exit(0)；单测替换掉。 */
  exitProcess?: () => void;
  /** 整体兜底时长，默认 SHELL_QUIT_WATCHDOG_MS；单测调小。 */
  watchdogMs?: number;
}

/** 「含后台」退出链的整体兜底：喊收手、停基座、关界面三步有一处挂着，到点就自己退。 */
export const SHELL_QUIT_WATCHDOG_MS = 15_000;

/**
 * 各退出入口统一走这里：按入口定范围，「含后台」先等基座收手再关停。
 * 重复进来（连点托盘、关到一半系统又关机）只走一趟，免得收手和关停交织。
 */
export function createShellQuitter(deps: ShellQuitDeps): (trigger: ShellQuitTrigger) => void {
  let started = false;
  return (trigger) => {
    if (started) return;
    started = true;
    if (quitScopeOf(trigger) === 'ui-only') {
      deps.shutdownShell();
      return;
    }
    // 整体兜底：这几步只要有一处挂着进程就一直不退，换版时启动器等旧版退会等到超时强杀。
    let finished = false;
    const watchdog = setTimeout(() => {
      if (finished) return;
      finished = true;
      console.warn('退出链没走完，直接退进程');
      (deps.exitProcess ?? (() => app.exit(0)))();
    }, deps.watchdogMs ?? SHELL_QUIT_WATCHDOG_MS);
    void deps
      .prepareBaseShutdown()
      .catch((error: unknown) => {
        (deps.warn ?? console.warn)('基座没来得及收手，照样关停', error);
      })
      .then(async () => {
        // 兜底已经退过一次就不再收手、关停，免得两边交织。
        if (finished) return;
        try {
          // 等基座真退（或强杀兜底）再关界面：外壳一退，正在进行的收手和被占的数据、单实例锁都留成孤儿。
          await deps.stopBase?.();
        } catch (error) {
          (deps.warn ?? console.warn)('基座没停干净，照样关停', error);
        }
        if (finished) return;
        finished = true;
        clearTimeout(watchdog);
        deps.shutdownShell();
      });
  };
}

/**
 * 启动档变了就按新档重建菜单：降到安全档、上次可用档时多出「回到正常启动」，
 * 经守护换回正常档后这一项要消失，免得再点一次又把刚换好的基座重启一遍。
 */
export function setTrayMode(tray: Tray, handlers: TrayHandlers, mode: StartMode): void {
  tray.setContextMenu(
    Menu.buildFromTemplate(buildTrayMenuTemplate({ ...handlers, currentMode: mode })),
  );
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
