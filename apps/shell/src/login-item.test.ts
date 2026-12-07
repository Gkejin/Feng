import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  LOGIN_BACKGROUND_ARG,
  LOGIN_START_ARG,
  createsWindowOnStartup,
  decideLoginItemDefault,
  isLoginStartArg,
  loginItemTarget,
  readLoginItem,
  relaunchArgs,
  startedAtLogin,
  startedInBackground,
  writeLoginItem,
  type LoginItemApi,
} from './login-item';

/** 外壳主进程起不来单测（要 Electron 运行时），启动流程只钉住源码里的顺序和条件。 */
const mainSource = readFileSync(new URL('../main.ts', import.meta.url), 'utf8');

function startBody(): string {
  const index = mainSource.indexOf('async function start(): Promise<void>');
  expect(index).toBeGreaterThanOrEqual(0);
  return mainSource.slice(index);
}

/** 假的系统接口：只记在内存里，绝不碰真注册表。 */
function fakeApi(initialOpen = false) {
  let open = initialOpen;
  const calls: { openAtLogin: boolean; path: string; args: string[] }[] = [];
  const api: LoginItemApi = {
    getLoginItemSettings: () => ({ openAtLogin: open }),
    setLoginItemSettings: (settings) => {
      calls.push(settings);
      open = settings.openAtLogin;
    },
  };
  return { api, calls };
}

const PACKAGED = {
  isPackaged: true,
  platform: 'win32' as const,
  testDataDir: false,
  launcherPath: 'D:\\风\\风.exe',
};

describe('开机启动', () => {
  it('打包后的 Windows 便携版：指向根目录启动器，带上开机启动参数', () => {
    expect(loginItemTarget(PACKAGED)).toEqual({
      path: 'D:\\风\\风.exe',
      args: [LOGIN_START_ARG, LOGIN_BACKGROUND_ARG],
    });
  });

  it('开发版、测试数据目录、不是 Windows、找不到启动器：都不提供，并说明原因', () => {
    expect(loginItemTarget({ ...PACKAGED, isPackaged: false })).toHaveProperty('reason');
    expect(loginItemTarget({ ...PACKAGED, testDataDir: true })).toHaveProperty('reason');
    expect(loginItemTarget({ ...PACKAGED, platform: 'linux' })).toHaveProperty('reason');
    expect(loginItemTarget({ ...PACKAGED, launcherPath: null })).toHaveProperty('reason');
  });

  it('打开、关掉都写给系统，写完读回真实状态；不提供时一次都不调系统接口', () => {
    const { api, calls } = fakeApi();
    const target = loginItemTarget(PACKAGED);
    expect(readLoginItem(api, target)).toEqual({ available: true, openAtLogin: false });
    expect(writeLoginItem(api, target, true)).toEqual({ available: true, openAtLogin: true });
    expect(writeLoginItem(api, target, false)).toEqual({ available: true, openAtLogin: false });
    expect(calls.map((call) => call.openAtLogin)).toEqual([true, false]);

    const dev = fakeApi();
    expect(
      writeLoginItem(dev.api, loginItemTarget({ ...PACKAGED, isPackaged: false }), true),
    ).toEqual({ available: false, reason: '开发版和测试环境不设开机启动' });
    expect(dev.calls).toEqual([]);
  });

  it('认得开机拉起的那次启动', () => {
    expect(startedAtLogin(['风.exe', LOGIN_START_ARG])).toBe(true);
    expect(startedAtLogin(['风.exe'])).toBe(false);
  });
});

describe('开机只起后台，不开窗口', () => {
  it('自启登记的参数里带后台标记', () => {
    const target = loginItemTarget(PACKAGED);
    expect('args' in target ? target.args : []).toContain(LOGIN_BACKGROUND_ARG);
  });

  it('带标记启动：不建窗口，后台照旧连上或拉起来', () => {
    const argv = ['风.exe', LOGIN_START_ARG, LOGIN_BACKGROUND_ARG];
    expect(createsWindowOnStartup(argv)).toBe(false);
    expect(startedInBackground(argv)).toBe(true);
    // 外壳照旧先把后台连上或拉起来，建窗口那一步才是带条件的。
    const body = startBody();
    const startBase = body.indexOf('startSupervisedBase(');
    const guard = body.indexOf('if (createsWindowOnStartup(process.argv))');
    expect(startBase).toBeGreaterThanOrEqual(0);
    expect(guard).toBeGreaterThan(startBase);
    const create = body.indexOf('await createWindow();', guard);
    expect(create).toBeGreaterThan(guard);
    expect(create - guard).toBeLessThan(400);
    // 托盘那条路：还没有窗口就现建一扇，建好露出来。
    expect(mainSource).toContain('void createWindow({ show: true });');
  });

  it('不带标记照旧开窗口', () => {
    expect(createsWindowOnStartup(['风.exe'])).toBe(true);
    expect(createsWindowOnStartup(['风.exe', LOGIN_START_ARG])).toBe(true);
    expect(startedInBackground(['风.exe', LOGIN_START_ARG])).toBe(false);
    // 手动打开、开始菜单、任务栏进来时，启动流程里照旧建窗口。
    expect(startBody()).toContain('await createWindow();');
  });

  it('这两个参数只属于自启：用户点出来的重开不带过去', () => {
    expect(isLoginStartArg(LOGIN_START_ARG)).toBe(true);
    expect(isLoginStartArg(LOGIN_BACKGROUND_ARG)).toBe(true);
    expect(isLoginStartArg('--数据目录=D:\\风\\数据')).toBe(false);
  });

  it('用户点出来的重开：自启那两个参数去掉，数据目录和其他参数原样按顺序留着', () => {
    expect(
      relaunchArgs([
        '--开机启动',
        '--数据目录=D:\\风\\我的数据',
        '--background',
        '--日志级别=debug',
      ]),
    ).toEqual(['--数据目录=D:\\风\\我的数据', '--日志级别=debug']);
    // 没带自启参数时一个都不动。
    expect(relaunchArgs(['--数据目录=D:\\风\\我的数据', '--日志级别=debug'])).toEqual([
      '--数据目录=D:\\风\\我的数据',
      '--日志级别=debug',
    ]);
    expect(relaunchArgs([])).toEqual([]);
    // 外壳「再试一次」重开走的就是它，不再原样带回 process.argv 让新进程只进托盘。
    expect(mainSource).toContain('app.relaunch({ args: relaunchArgs(process.argv.slice(1)) })');
  });
});

describe('发布版第一次运行默认打开开机启动', () => {
  it('第一次：系统里没开就写开，并记下标记', () => {
    const { api, calls } = fakeApi();
    const target = loginItemTarget(PACKAGED);
    expect(decideLoginItemDefault(target, false, api)).toEqual({ write: true, flag: true });
    // 外壳照决定写一次，系统里真的开了。
    writeLoginItem(api, target, true);
    expect(calls.map((call) => call.openAtLogin)).toEqual([true]);
  });

  it('标记已经有了：什么都不做，也不读系统', () => {
    const { api, calls } = fakeApi();
    const target = loginItemTarget(PACKAGED);
    expect(decideLoginItemDefault(target, true, api)).toEqual({ write: false, flag: true });
    expect(calls).toEqual([]);
  });

  it('开发版：不写也不记标记', () => {
    const { api, calls } = fakeApi();
    const target = loginItemTarget({ ...PACKAGED, isPackaged: false });
    expect(decideLoginItemDefault(target, false, api)).toEqual({ write: false, flag: false });
    expect(calls).toEqual([]);
  });

  it('系统里已经开了：只补记标记，不重复写', () => {
    const { api, calls } = fakeApi(true);
    const target = loginItemTarget(PACKAGED);
    expect(readLoginItem(api, target)).toEqual({ available: true, openAtLogin: true });
    expect(decideLoginItemDefault(target, false, api)).toEqual({ write: false, flag: true });
    expect(calls).toEqual([]);
  });
});
