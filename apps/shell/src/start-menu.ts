import { join } from 'node:path';
import type { StartMenuState } from '@feng/contracts';

/**
 * 开始菜单入口：免安装版没有安装程序替它建，Windows 通知又认「开始菜单里带 AppUserModelID 的快捷方式」，
 * 所以只在用户点「放一个」时建一个，AUMID 用固定串：用 exe 路径的话，换了盘符系统就当成另一个应用。
 * 换了盘符或挪了文件夹，自己建的那个跟着改指向；不是自己建的不碰。
 */

/** 固定串，和打包配置里的 appId 同值；启动时 app.setAppUserModelId 用的也是它。 */
export const APP_USER_MODEL_ID = 'com.feng.desktop';

export const START_MENU_SHORTCUT_FILE = '风.lnk';

export interface ShortcutDetails {
  readonly target: string;
  readonly args?: string;
  readonly cwd?: string;
  readonly description?: string;
  readonly icon?: string;
  readonly iconIndex?: number;
  readonly appUserModelId?: string;
}

export interface StartMenuDeps {
  readonly platform: NodeJS.Platform;
  /** %APPDATA%，开始菜单「程序」文件夹在它下面。 */
  readonly appDataDir: string;
  /** 快捷方式要指向的程序：打包后是自己的 exe，开发时是 electron.exe。 */
  readonly target: string;
  /** 开发时要带上启动参数，打包后是空串。 */
  readonly args: string;
  readonly cwd: string;
  readonly icon?: string;
  readonly exists: (path: string) => boolean;
  readonly readShortcut: (path: string) => ShortcutDetails;
  readonly writeShortcut: (
    path: string,
    operation: 'create' | 'replace',
    details: ShortcutDetails,
  ) => boolean;
  /** 删进回收站。 */
  readonly trash: (path: string) => Promise<void>;
}

export function startMenuShortcutPath(appDataDir: string): string {
  return join(
    appDataDir,
    'Microsoft',
    'Windows',
    'Start Menu',
    'Programs',
    START_MENU_SHORTCUT_FILE,
  );
}

function samePath(left: string | undefined, right: string): boolean {
  return (left ?? '').toLowerCase() === right.toLowerCase();
}

function readOrNull(deps: StartMenuDeps, path: string): ShortcutDetails | null {
  try {
    return deps.readShortcut(path);
  } catch {
    return null;
  }
}

export function inspectStartMenu(deps: StartMenuDeps): StartMenuState {
  if (deps.platform !== 'win32') {
    return 'unsupported';
  }
  const path = startMenuShortcutPath(deps.appDataDir);
  if (!deps.exists(path)) {
    return 'missing';
  }
  const details = readOrNull(deps, path);
  if (details === null) {
    return 'stale';
  }
  if (
    details.appUserModelId !== APP_USER_MODEL_ID ||
    !samePath(details.target, deps.target) ||
    (details.args ?? '') !== deps.args
  ) {
    return 'stale';
  }
  return 'present';
}

function shortcutDetails(deps: StartMenuDeps): ShortcutDetails {
  return {
    target: deps.target,
    args: deps.args,
    cwd: deps.cwd,
    description: '风',
    appUserModelId: APP_USER_MODEL_ID,
    ...(deps.icon === undefined ? {} : { icon: deps.icon, iconIndex: 0 }),
  };
}

/**
 * 启动时调（只在打包后的程序里）：没有就建，指向不对或 AUMID 不对就重写，都对就不动。
 * 带和 app.setAppUserModelId 同一个 AUMID；程序挪了位置也跟得上。
 * 不登记通知激活器、不写注册表：这一期只要程序开着时通知弹得出来、点了能回到窗口。
 */
export function ensureStartMenuShortcut(deps: StartMenuDeps): StartMenuState {
  const state = inspectStartMenu(deps);
  if (state === 'unsupported' || state === 'present') {
    return state;
  }
  const path = startMenuShortcutPath(deps.appDataDir);
  const written = deps.writeShortcut(
    path,
    state === 'missing' ? 'create' : 'replace',
    shortcutDetails(deps),
  );
  return written ? inspectStartMenu(deps) : state;
}

/** 用户点「放一个」：没有就建，有但不对就改成对的。 */
export function placeStartMenuShortcut(deps: StartMenuDeps): StartMenuState {
  return ensureStartMenuShortcut(deps);
}

/** 设置页「开始菜单入口」关掉时调：删进回收站，用户能自己还原。 */
export async function removeStartMenuShortcut(deps: StartMenuDeps): Promise<StartMenuState> {
  if (deps.platform !== 'win32') {
    return 'unsupported';
  }
  const path = startMenuShortcutPath(deps.appDataDir);
  if (deps.exists(path)) {
    await deps.trash(path);
  }
  return inspectStartMenu(deps);
}
