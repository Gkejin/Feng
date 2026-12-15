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

/** 托盘留给界面的事：现在只有「新对话」。 */
export type TrayCommand = 'newChat';
/** 外壳通知界面「托盘留了事，来取」；载荷是空的，界面收到就去取。 */
export const TRAY_COMMAND_CHANNEL = 'host:tray-command';
/** 界面来取托盘留下的事：取走就清，界面晚加载时也靠这一下补上。 */
export const TRAY_COMMAND_TAKE_CHANNEL = 'host:tray-command:take';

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

/**
 * 托盘上显示的风现在的样子，外壳从后台事件里攒出来：
 * 派活的「任务」和对话里「在回话的成员」分开数，新回复、等你回话只数主窗口没在前台时来的。
 */
export interface TrayActivity {
  /** 后台连上没有：没连上时别的数都不可信，菜单只说没连上。 */
  readonly connected: boolean;
  /** 派活全部暂停着。 */
  readonly paused: boolean;
  /** 派活在跑的任务（没收尾的会话）件数。 */
  readonly runningTasks: number;
  /** 有成员正在回话的对话个数。 */
  readonly replyingChats: number;
  /** 你没在看时回完话的对话个数。 */
  readonly newReplies: number;
  /** 你没在看时停下来等你回话（要你批准或回答）的地方。 */
  readonly waitingYou: number;
}

/** 「在不在忙、几件在跑」那一句。 */
export function trayBusyText(activity: TrayActivity): string {
  if (!activity.connected) return '后台没连上';
  const parts: string[] = [];
  if (activity.runningTasks > 0) parts.push(`${activity.runningTasks} 件任务在跑`);
  if (activity.replyingChats > 0) parts.push(`${activity.replyingChats} 个对话在回话`);
  if (activity.paused) {
    // 全部暂停会停掉在跑的轮次；暂停那一下还没收完时照实写还剩几件。
    return parts.length === 0 ? '已全部暂停' : `已全部暂停，还有 ${parts.join('，')}`;
  }
  return parts.length === 0 ? '风闲着' : `正在干活：${parts.join('，')}`;
}

/** 「有没有新回复」那一句；没有就是空字符串，菜单不出这一行。 */
export function trayReplyText(activity: TrayActivity): string {
  if (!activity.connected) return '';
  const parts: string[] = [];
  if (activity.newReplies > 0) parts.push(`${activity.newReplies} 个对话有新回复`);
  if (activity.waitingYou > 0) parts.push(`${activity.waitingYou} 处等你回话`);
  return parts.join('，');
}

/** 鼠标停在托盘图标上显示的字：风 · 在不在忙 · 有没有新回复；还没收到后台消息时只写「风」。 */
export function trayTooltip(activity: TrayActivity | undefined): string {
  if (activity === undefined) return '风';
  return ['风', trayBusyText(activity), trayReplyText(activity)]
    .filter((part) => part !== '')
    .join(' · ');
}

/** 托盘攒状态要的派活状态切片：只看暂停没有、哪些会话还没收尾。 */
export interface TrayDispatchSlice {
  readonly paused: boolean;
  readonly runningSessions: readonly { readonly sessionId: string; readonly status?: string }[];
}

/** 托盘关心的成员提醒：回完话算新回复，要批准、要回答算等你回话，被停下不算。 */
export interface TrayAttentionSlice {
  readonly sessionId: string;
  readonly conversationId?: string;
  readonly memberId: string;
  readonly reason: string;
}

export interface TrayActivityTracker {
  /** 后台连上、断开；断开时在跑的数清零。 */
  setConnected(connected: boolean): boolean;
  acceptDispatchState(state: TrayDispatchSlice): boolean;
  /** 某个对话里正在回话的成员（群聊时间线、群状态带来的那份）。 */
  acceptChatRunning(sessionId: string, running: readonly string[]): boolean;
  /** 对话删掉了，或群聊插件关了（不给编号）：不再算它在回话。 */
  forgetChats(sessionId?: string): boolean;
  /** 派活插件关了：任务数、暂停都清掉。 */
  forgetDispatch(): boolean;
  /** 成员提醒；windowFocused 为真说明人正看着主窗口，不往托盘上记。 */
  acceptAttention(event: TrayAttentionSlice, windowFocused: boolean): boolean;
  /** 人回到主窗口：新回复、等你回话都算看过了。 */
  markSeen(): boolean;
  snapshot(): TrayActivity;
}

/**
 * 从后台事件里攒托盘要显示的样子。每个入口返回这次有没有变，变了外壳才重建菜单。
 * 新回复、等你回话按「对话 + 成员」去重：同一个成员连着发几次提醒只算一处。
 */
export function createTrayActivityTracker(): TrayActivityTracker {
  let connected = false;
  let paused = false;
  let runningTasks = 0;
  const chats = new Map<string, number>();
  const replies = new Set<string>();
  const waiting = new Set<string>();
  let last = '';

  function snapshot(): TrayActivity {
    let replyingChats = 0;
    for (const count of chats.values()) if (count > 0) replyingChats += 1;
    return {
      connected,
      paused,
      runningTasks,
      replyingChats,
      newReplies: new Set([...replies].map((key) => key.split('\u0000')[0])).size,
      waitingYou: waiting.size,
    };
  }

  function changed(): boolean {
    const next = JSON.stringify(snapshot());
    if (next === last) return false;
    last = next;
    return true;
  }

  last = JSON.stringify(snapshot());

  return {
    setConnected(value) {
      connected = value;
      if (!value) {
        // 后台断了、重启了：在跑的轮次跟着没了，重连后由新事件重新数，别留着旧数。
        chats.clear();
        paused = false;
        runningTasks = 0;
      }
      return changed();
    },
    acceptDispatchState(state) {
      paused = state.paused;
      runningTasks = state.runningSessions.filter((item) => item.status !== 'closed').length;
      return changed();
    },
    acceptChatRunning(sessionId, running) {
      if (sessionId === '') return false;
      if (running.length === 0) chats.delete(sessionId);
      else chats.set(sessionId, running.length);
      return changed();
    },
    forgetChats(sessionId) {
      if (sessionId === undefined) chats.clear();
      else chats.delete(sessionId);
      return changed();
    },
    forgetDispatch() {
      paused = false;
      runningTasks = 0;
      return changed();
    },
    acceptAttention(event, windowFocused) {
      const chat = event.conversationId ?? event.sessionId;
      const key = `${chat}\u0000${event.memberId}`;
      if (event.reason === 'completed') {
        waiting.delete(key);
        if (!windowFocused) replies.add(key);
      } else if (event.reason === 'waiting_approval' || event.reason === 'waiting_answer') {
        if (!windowFocused) waiting.add(key);
      } else if (event.reason === 'aborted') {
        waiting.delete(key);
      }
      return changed();
    },
    markSeen() {
      replies.clear();
      waiting.clear();
      return changed();
    },
    snapshot,
  };
}

export interface TrayHandlers {
  onShow: () => void;
  /** 只关界面：窗口和界面进程退掉，基座留着继续跑。 */
  onCloseWindow: () => void;
  /** 彻底退出（后台一起停）：先让基座收手，再连基座一起退。 */
  onQuit: () => void;
  /** 以指定档位重新启动应用（含回到正常启动）。 */
  onStartWith: (mode: StartMode) => void;
  /** 当前档位，用来给对应项打勾。 */
  currentMode?: StartMode;
  /** 呼出随手记速记小窗；不给就不出这一项。 */
  onQuickMemo?: () => void;
  /** 随手记插件开着没有：关着时这一项置灰，写明插件没开。不给当开着。 */
  quickMemoEnabled?: boolean;
  /** 随手记的全局快捷键（Electron 写法）；空或不给就不在菜单项旁边写键。 */
  quickMemoAccelerator?: string;
  /** 打开风并开一个新对话；不给就不出这一项。 */
  onNewChat?: () => void;
  /** 群聊插件开着没有：关着时不出「新对话」（开不了）。不给当开着。 */
  newChatEnabled?: boolean;
  /** 全部暂停派活；和 onResumeAll 一起给才出这一项。 */
  onPauseAll?: () => void;
  /** 全部继续派活。 */
  onResumeAll?: () => void;
  /** 风现在的样子；不给就不出状态行（建托盘那一刻还没收到后台事件）。 */
  activity?: TrayActivity;
}

/** 托盘菜单上两项退出的字：差别写在名字里，不用点开猜。 */
export const TRAY_CLOSE_WINDOW_LABEL = '关闭窗口（后台继续干活）';
export const TRAY_QUIT_LABEL = '彻底退出（后台一起停）';

/**
 * 菜单从上到下：风现在在不在忙、有没有新回复（只读的两行），然后是常用入口
 * 打开风、新对话、随手记（旁边写快捷键）、全部暂停或全部继续，最后两项退出。
 * 「用上次能用的配置启动」「安全模式启动」不放入托盘菜单，避免给普通用户增加干扰；
 * 启动出错时应用自己退回上次能用的配置、界面顶上给提示。只有正处在非正常档时多一项「回到正常启动」，免得困在里面。
 */
export function buildTrayMenuTemplate(handlers: TrayHandlers): MenuItemConstructorOptions[] {
  const currentMode = handlers.currentMode ?? 'normal';
  const activity = handlers.activity;
  const statusItems: MenuItemConstructorOptions[] =
    activity === undefined
      ? []
      : [
          { label: trayBusyText(activity), enabled: false },
          ...(trayReplyText(activity) === ''
            ? []
            : [{ label: trayReplyText(activity), enabled: false }]),
          { type: 'separator' },
        ];
  const memoAccelerator = handlers.quickMemoAccelerator?.trim() ?? '';
  const pauseItems: MenuItemConstructorOptions[] =
    handlers.onPauseAll === undefined || handlers.onResumeAll === undefined
      ? []
      : activity?.paused === true
        ? [
            {
              label: '全部继续',
              click: handlers.onResumeAll,
              enabled: activity.connected,
            },
          ]
        : [
            {
              label: '全部暂停',
              click: handlers.onPauseAll,
              enabled: activity?.connected !== false,
            },
          ];
  return [
    ...statusItems,
    { label: '打开风', click: handlers.onShow },
    ...(handlers.onNewChat === undefined || handlers.newChatEnabled === false
      ? []
      : [{ label: '新对话', click: handlers.onNewChat }]),
    // 随手记：不开主窗口，直接弹速记小窗记一笔。旁边写的键只是提示，按键由全局快捷键管，菜单不另占。
    ...(handlers.onQuickMemo === undefined
      ? []
      : handlers.quickMemoEnabled === false
        ? [{ label: '随手记（插件没开）', enabled: false }]
        : [
            {
              label: '随手记',
              click: handlers.onQuickMemo,
              ...(memoAccelerator === ''
                ? {}
                : { accelerator: memoAccelerator, registerAccelerator: false }),
            },
          ]),
    ...pauseItems,
    ...(currentMode === 'normal'
      ? []
      : [{ label: '回到正常启动', click: () => handlers.onStartWith('normal') }]),
    { type: 'separator' },
    // 两项分开：关窗口只退界面，基座留着继续干活；要连基座一起退点下面这项，先收手再关。
    { label: TRAY_CLOSE_WINDOW_LABEL, click: handlers.onCloseWindow },
    { label: TRAY_QUIT_LABEL, click: handlers.onQuit },
  ];
}

/** 哪个出口退到哪一层。 */
export type ShellQuitTrigger =
  'close-window' | 'alt-f4' | 'before-quit' | 'tray-quit' | 'session-end';

export type ShellQuitScope = 'ui-only' | 'with-base';

/**
 * 关窗口、Alt+F4、before-quit（app.quit()、换版本交接）只退界面：基座留着继续跑，下次打开风直接连上；
 * 托盘「彻底退出（后台一起停）」和系统关机、注销要连基座一起退，先让基座把手里的话收干净。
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

/** 风的样子、随手记的键变了：按最新的重建菜单、换悬停字。 */
export function refreshTray(tray: Tray, handlers: TrayHandlers): void {
  tray.setContextMenu(Menu.buildFromTemplate(buildTrayMenuTemplate(handlers)));
  tray.setToolTip(trayTooltip(handlers.activity));
}

export function createTray(handlers: TrayHandlers): Tray {
  const icon = nativeImage.createFromPath(TRAY_ICON_PATH);
  if (icon.isEmpty()) {
    // 空图标在托盘里是一块看不见的空白，用户找不到入口；直接报错比悄悄放一个空位好查。
    throw new Error(`托盘图标读不出来：${TRAY_ICON_PATH}`);
  }
  const tray = new Tray(icon);
  tray.setToolTip(trayTooltip(handlers.activity));
  tray.setContextMenu(Menu.buildFromTemplate(buildTrayMenuTemplate(handlers)));
  tray.on('click', handlers.onShow);
  return tray;
}
