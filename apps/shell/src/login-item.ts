/**
 * 开机启动：登录 Windows 后自动打开风，安静地待在托盘里，不弹主窗口。
 * 启动项指向便携根目录的启动器，换版本以后照样能起来；开发版和测试数据目录下不提供，免得往注册表写一条指向 electron.exe 的项。
 * 这里只拼参数和读写结果，真正调 Electron 的 setLoginItemSettings 由外壳注入，单测一律用假的。
 */

/** 开机拉起时带上这个参数：主窗口不显示，只进托盘。 */
export const LOGIN_START_ARG = '--开机启动';

/**
 * 自启登记里再带一个后台标记：这次启动只把后台连上或拉起来，不建窗口；
 * 用户点托盘图标或再打开一次风，才现建窗口。
 */
export const LOGIN_BACKGROUND_ARG = '--background';

export interface LoginItemTarget {
  readonly path: string;
  readonly args: readonly string[];
}

export interface LoginItemApi {
  getLoginItemSettings(options: { path: string; args: string[] }): { openAtLogin: boolean };
  setLoginItemSettings(settings: { openAtLogin: boolean; path: string; args: string[] }): void;
}

export type LoginItemState =
  | { readonly available: false; readonly reason: string }
  | { readonly available: true; readonly openAtLogin: boolean };

export interface LoginItemEnvironment {
  readonly isPackaged: boolean;
  readonly platform: NodeJS.Platform;
  /** 测试数据目录（FENG_DATA_DIR）下一律不提供。 */
  readonly testDataDir: boolean;
  /** 便携根目录里的启动器；找不到就是 null。 */
  readonly launcherPath: string | null;
}

/** 能不能设开机启动、设的话指向哪；不能设时给一句人话原因。 */
export function loginItemTarget(
  env: LoginItemEnvironment,
): LoginItemTarget | { readonly reason: string } {
  if (env.platform !== 'win32') return { reason: '只有 Windows 上能设开机启动' };
  if (!env.isPackaged || env.testDataDir) return { reason: '开发版和测试环境不设开机启动' };
  if (env.launcherPath === null) return { reason: '找不到便携文件夹里的启动器，设不了开机启动' };
  return { path: env.launcherPath, args: [LOGIN_START_ARG, LOGIN_BACKGROUND_ARG] };
}

function isTarget(value: LoginItemTarget | { readonly reason: string }): value is LoginItemTarget {
  return 'path' in value;
}

export function readLoginItem(
  api: LoginItemApi,
  target: LoginItemTarget | { readonly reason: string },
): LoginItemState {
  if (!isTarget(target)) return { available: false, reason: target.reason };
  const settings = api.getLoginItemSettings({ path: target.path, args: [...target.args] });
  return { available: true, openAtLogin: settings.openAtLogin };
}

/** 写完再读一遍，界面显示的是系统里真实的状态，不是想当然的那个。 */
export function writeLoginItem(
  api: LoginItemApi,
  target: LoginItemTarget | { readonly reason: string },
  openAtLogin: boolean,
): LoginItemState {
  if (!isTarget(target)) return { available: false, reason: target.reason };
  api.setLoginItemSettings({ openAtLogin, path: target.path, args: [...target.args] });
  return readLoginItem(api, target);
}

/** 设置里记下「开机启动已按默认设过」的键；值为 true 就再也不自动改开机启动。 */
export const LOGIN_ITEM_DEFAULTED_KEY = 'loginItem.defaulted';

export interface LoginItemDefaultDecision {
  /** 要不要往系统写一次开机登记（打开）。 */
  readonly write: boolean;
  /** 这次之后「开机启动已按默认设过」该记的值。 */
  readonly flag: boolean;
}

/**
 * 发布版第一次运行决定要不要默认打开开机启动：纯判断，不写系统也不写设置。
 * 标记已经有了就什么都不做；target 不可用就不写也不记标记；
 * 系统里已经开着（用户手动开过）只补记标记，不重复写。
 */
export function decideLoginItemDefault(
  target: LoginItemTarget | { readonly reason: string },
  alreadyDefaulted: boolean,
  api: LoginItemApi,
): LoginItemDefaultDecision {
  // 已经按默认设过：不管系统现在是开是关，一律照设置走。
  if (alreadyDefaulted) return { write: false, flag: true };
  // 开发版、测试目录、找不到启动器：不写也不记。
  if (!isTarget(target)) return { write: false, flag: false };
  // 系统里已经开了：只补记标记，别再写一遍。
  const current = readLoginItem(api, target);
  if (current.available && current.openAtLogin) return { write: false, flag: true };
  // 第一次：写开，并记标记。
  return { write: true, flag: true };
}

/** 这次是不是开机自动拉起的：是的话主窗口先不显示。 */
export function startedAtLogin(argv: readonly string[]): boolean {
  return argv.includes(LOGIN_START_ARG);
}

/** 这次是不是「只起后台」的那次启动：自启登记带的就是它。 */
export function startedInBackground(argv: readonly string[]): boolean {
  return argv.includes(LOGIN_BACKGROUND_ARG);
}

/** 这两个参数只属于开机自启：用户点出来的重开（换档、再试一次）不带过去。 */
export function isLoginStartArg(arg: string): boolean {
  return arg === LOGIN_START_ARG || arg === LOGIN_BACKGROUND_ARG;
}

/**
 * 用户点出来的重开（换数据目录再试一次）要带给新进程的参数：自启那两个参数去掉，其余原样、顺序不变。
 * --数据目录= 这类参数必须留着，否则新进程会跳回默认目录。
 */
export function relaunchArgs(argv: readonly string[]): string[] {
  return argv.filter((arg) => !isLoginStartArg(arg));
}

/**
 * 这次启动要不要建窗口：带后台标记就只把后台连上或拉起来，窗口等用户要的时候再建。
 * 不带标记（手动打开、开始菜单、固定到任务栏）照旧建窗口。
 */
export function createsWindowOnStartup(argv: readonly string[]): boolean {
  return !startedInBackground(argv);
}
