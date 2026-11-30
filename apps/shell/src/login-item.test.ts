import { describe, expect, it } from 'vitest';
import {
  LOGIN_START_ARG,
  loginItemTarget,
  readLoginItem,
  startedAtLogin,
  writeLoginItem,
  type LoginItemApi,
} from './login-item';

/** 假的系统接口：只记在内存里，绝不碰真注册表。 */
function fakeApi() {
  let open = false;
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
    expect(loginItemTarget(PACKAGED)).toEqual({ path: 'D:\\风\\风.exe', args: [LOGIN_START_ARG] });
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
