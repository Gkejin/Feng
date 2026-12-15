/**
 * 全局快捷键「随手问」：任何程序在前台时按设置里的快捷键，把风的主窗口调到最前，
 * 并通知界面把光标放进输入框。注册失败（多半被别的程序占了）只记日志，不影响启动。
 * 开机只起后台时没有窗口：按下先现建一扇（复用托盘那条建窗路径），页面加载完再聚焦输入框。
 */
import { app, globalShortcut } from 'electron';

export const FOCUS_COMPOSER_CHANNEL = 'host:focus-composer';
export const SHORTCUT_STATUS_CHANNEL = 'host:shortcut-status';
/** 界面晚加载时主动来取：注册可能早于建窗，那时界面还没挂监听，推送会丢。 */
export const SHORTCUT_STATUS_GET_CHANNEL = 'host:shortcut-status:get';

export interface ShortcutStatus {
  readonly accelerator: string;
  readonly ok: boolean;
  /** 测试期被闸拦下、没真注册时为 true：界面照常显示键位，数据上看得出来这个键没占住。 */
  readonly skipped?: boolean;
}

/** 最近一次注册结果；还没注册过是 null。 */
let lastStatus: ShortcutStatus | null = null;
/** 当前已注册的键，改键时先注销它；还没注册过是 null。 */
let currentAccelerator: string | null = null;
/** 启动时记下取窗/建窗能力，改键沿用同一套推送通道。 */
let currentHost: ShortcutWindowHost = {
  getWindow: () => null,
  ensureWindow: () => Promise.resolve(null),
};

export function lastShortcutStatus(): ShortcutStatus | null {
  return lastStatus;
}

/** 本模块用到的窗口能力；BrowserWindow 天然满足。 */
export interface ShortcutWindow {
  isDestroyed(): boolean;
  isMinimized(): boolean;
  restore(): void;
  show(): void;
  focus(): void;
  webContents: { isDestroyed(): boolean; send(channel: string, ...args: unknown[]): void };
}

/** 主进程交给快捷键的窗口能力：取当前窗，没有就现建并等页面加载完。 */
export interface ShortcutWindowHost {
  getWindow(): ShortcutWindow | null;
  ensureWindow(): Promise<ShortcutWindow | null>;
}

/** 把注册结果推给主窗；窗口还没加载好或已销毁就跳过，照发 focus-composer 的方式走。 */
function pushShortcutStatus(
  host: ShortcutWindowHost,
  accelerator: string,
  ok: boolean,
  skipped = false,
): void {
  const status: ShortcutStatus = skipped ? { accelerator, ok, skipped: true } : { accelerator, ok };
  // 先记下来：窗口还没加载好时推送发不出去，界面稍后自己来取。
  lastStatus = status;
  const window = host.getWindow();
  if (window === null || window.isDestroyed() || window.webContents.isDestroyed()) return;
  window.webContents.send(SHORTCUT_STATUS_CHANNEL, status);
}

/** 有窗口就显示、聚焦并把光标送进随手问输入框。 */
function focusComposer(window: ShortcutWindow): void {
  if (window.isMinimized()) window.restore();
  window.show();
  window.focus();
  if (!window.webContents.isDestroyed()) {
    window.webContents.send(FOCUS_COMPOSER_CHANNEL);
  }
}

/** 真正注册一个键，返回是否成功；推送交给调用方。 */
function register(host: ShortcutWindowHost, accelerator: string): boolean {
  let registered: boolean;
  try {
    registered = globalShortcut.register(accelerator, () => {
      void (async () => {
        const existing = host.getWindow();
        if (existing !== null && !existing.isDestroyed()) {
          focusComposer(existing);
          return;
        }
        // 开机只起后台时还没有窗口：复用托盘那条建窗路径，等页面加载完再聚焦。
        const window = await host.ensureWindow();
        if (window === null || window.isDestroyed()) return;
        focusComposer(window);
      })();
    });
  } catch (error: unknown) {
    console.warn(`快捷键 ${accelerator} 注册出错`, error);
    return false;
  }
  if (!registered) {
    console.warn(`快捷键 ${accelerator} 没注册上：可能被别的程序占用`);
    return false;
  }
  return true;
}

/**
 * e2e 不注册全局快捷键的闸：测试窗口和用户本机开着的风会抢同一个键（Ctrl+Shift+Space），
 * 这边注册失败，界面就出「被别的软件占用」提示条、整页往下推，截图基线全挂。
 * 留一个顶掉的开关：专门测快捷键的那套给 FENG_E2E_SHORTCUT=1，照旧真注册。
 */
function shortcutRegistrationSkipped(): boolean {
  if (process.env['FENG_E2E_NO_SHORTCUT'] !== '1') return false;
  return process.env['FENG_E2E_SHORTCUT'] !== '1';
}

/**
 * 被闸拦住时按「注册成功」记账：界面照常显示键位、不弹提示条，但这个键没真占住。
 * currentAccelerator 清空，改键时不会去注销一个从没注册的键。
 * 状态里带 skipped:true：谁读 lastShortcutStatus 或界面数据都看得出这不是真注册。
 */
function pretendRegistered(host: ShortcutWindowHost, accelerator: string): void {
  currentAccelerator = null;
  pushShortcutStatus(host, accelerator, true, true);
}

/** 启动时按设置里的键注册快捷键；返回是否注册成功。 */
export function installGlobalShortcut(host: ShortcutWindowHost, accelerator: string): boolean {
  currentHost = host;
  if (shortcutRegistrationSkipped()) {
    pretendRegistered(host, accelerator);
    return true;
  }
  const ok = register(host, accelerator);
  if (ok) {
    currentAccelerator = accelerator;
    app.on('will-quit', () => {
      globalShortcut.unregisterAll();
    });
  }
  pushShortcutStatus(host, accelerator, ok);
  return ok;
}

/** 设置里改了快捷键：先注销旧键再注册新键；新键被占就退回旧键并推 ok:false。 */
export function updateQuickAskShortcut(accelerator: string): boolean {
  const host = currentHost;
  if (shortcutRegistrationSkipped()) {
    // 改键也走同一道闸：没真注册过，不必注销旧键，界面照常看到新键在位。
    pretendRegistered(host, accelerator);
    return true;
  }
  const old = currentAccelerator;
  if (old !== null) {
    try {
      globalShortcut.unregister(old);
    } catch (error: unknown) {
      console.warn(`快捷键 ${old} 注销出错`, error);
    }
  }
  const ok = register(host, accelerator);
  if (ok) {
    currentAccelerator = accelerator;
    pushShortcutStatus(host, accelerator, true);
    return true;
  }
  // 新键没占上：旧键能退回就退回，状态按新键失败记。
  if (old !== null && register(host, old)) {
    currentAccelerator = old;
  } else {
    currentAccelerator = null;
  }
  pushShortcutStatus(host, accelerator, false);
  return false;
}

/*
 * 全局快捷键「随手记」：和随手问各管各的键、各记各的状态，按下只呼出速记小窗，不动主窗口。
 * 设置里清空就是不要这个键；和随手问撞了按被占处理，免得一个键两头抢。
 */
export const QUICK_MEMO_SHORTCUT_STATUS_CHANNEL = 'host:quick-memo-shortcut-status';
export const QUICK_MEMO_SHORTCUT_STATUS_GET_CHANNEL = 'host:quick-memo-shortcut-status:get';

/** 随手记快捷键要的外壳能力：按下时呼出速记框，状态推给主窗。 */
export interface QuickMemoShortcutHost {
  onPress(): void;
  getWindow(): ShortcutWindow | null;
}

let lastMemoStatus: ShortcutStatus | null = null;
let currentMemoAccelerator: string | null = null;
let memoQuitHooked = false;
let memoHost: QuickMemoShortcutHost = { onPress: () => undefined, getWindow: () => null };
/** 设置里要的随手记键位：插件关着时不占，装回来按它重新占。 */
let memoWanted = '';
/** 随手记插件在不在：关着就不占全局键，免得插件关了还挡着别的软件用这个键。 */
let memoPluginOn = true;

export function lastQuickMemoShortcutStatus(): ShortcutStatus | null {
  return lastMemoStatus;
}

function pushQuickMemoStatus(accelerator: string, ok: boolean, skipped = false): void {
  const status: ShortcutStatus = skipped ? { accelerator, ok, skipped: true } : { accelerator, ok };
  lastMemoStatus = status;
  const window = memoHost.getWindow();
  if (window === null || window.isDestroyed() || window.webContents.isDestroyed()) return;
  window.webContents.send(QUICK_MEMO_SHORTCUT_STATUS_CHANNEL, status);
}

function registerQuickMemo(accelerator: string): boolean {
  // 和随手问同一个键：两头只会有一头生效，这里直接算被占，提示用户换一个。
  if (currentAccelerator !== null && currentAccelerator === accelerator) {
    console.warn(`随手记快捷键 ${accelerator} 和随手问撞了`);
    return false;
  }
  let registered: boolean;
  try {
    registered = globalShortcut.register(accelerator, () => {
      memoHost.onPress();
    });
  } catch (error: unknown) {
    console.warn(`随手记快捷键 ${accelerator} 注册出错`, error);
    return false;
  }
  if (!registered) console.warn(`随手记快捷键 ${accelerator} 没注册上：可能被别的程序占用`);
  return registered;
}

function unregisterQuickMemo(): void {
  const old = currentMemoAccelerator;
  currentMemoAccelerator = null;
  if (old === null) return;
  try {
    globalShortcut.unregister(old);
  } catch (error: unknown) {
    console.warn(`随手记快捷键 ${old} 注销出错`, error);
  }
}

/** 按设置注册随手记快捷键；空字符串表示不要这个键，算成功。返回是否占上。 */
export function installQuickMemoShortcut(
  host: QuickMemoShortcutHost,
  accelerator: string,
): boolean {
  memoHost = host;
  return updateQuickMemoShortcut(accelerator);
}

/** 设置里改了随手记快捷键：先放掉旧键再占新键；新键被占就退回旧键，状态按新键失败记。 */
export function updateQuickMemoShortcut(accelerator: string): boolean {
  const wanted = accelerator.trim();
  memoWanted = wanted;
  if (!memoPluginOn) {
    // 插件关着：只记下键位不占；状态按「没冲突」报，设置页不显示被占。
    unregisterQuickMemo();
    pushQuickMemoStatus(wanted, true);
    return true;
  }
  if (shortcutRegistrationSkipped()) {
    currentMemoAccelerator = null;
    pushQuickMemoStatus(wanted, true, true);
    return true;
  }
  const old = currentMemoAccelerator;
  if (old === wanted && wanted !== '') {
    pushQuickMemoStatus(wanted, true);
    return true;
  }
  unregisterQuickMemo();
  if (wanted === '') {
    pushQuickMemoStatus('', true);
    return true;
  }
  if (registerQuickMemo(wanted)) {
    currentMemoAccelerator = wanted;
    if (!memoQuitHooked) {
      memoQuitHooked = true;
      app.on('will-quit', () => {
        globalShortcut.unregisterAll();
      });
    }
    pushQuickMemoStatus(wanted, true);
    return true;
  }
  if (old !== null && registerQuickMemo(old)) currentMemoAccelerator = old;
  pushQuickMemoStatus(wanted, false);
  return false;
}

/**
 * 随手记插件装上或关掉：关掉时放掉全局键，装回来按设置里的键位重新占。
 * 外壳收到插件装载、卸载事件时调；没变就什么都不做。
 */
export function setQuickMemoShortcutActive(on: boolean): boolean {
  if (memoPluginOn === on) return true;
  memoPluginOn = on;
  if (!on) {
    unregisterQuickMemo();
    return true;
  }
  return updateQuickMemoShortcut(memoWanted);
}
