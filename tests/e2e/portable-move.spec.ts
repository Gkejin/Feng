// 覆盖：plugins/butler
import { cpSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, parse } from 'node:path';
import { expect, test, type ElectronApplication } from '@playwright/test';
import { launchApp } from './helpers/appWindow';

/**
 * 便携版搬家：在系统临时目录里拷两份，各打开一次，数据跟着走、%APPDATA% 不多东西。
 * 只在产物上跑（verify:e2e:产物 给 FENG_E2E_EXE）：源码态的数据在仓库的 运行数据\ 里，不跟 exe 走。
 * 不给数据目录覆盖：数据就写在 exe 旁边的 数据\ 里，和用户双击打开时一样。
 */
const productExe = process.env['FENG_E2E_EXE'];

/** Electron 默认在 %APPDATA% 下按这几个名字建目录：产品名、根包名、壳包名的作用域。 */
const APP_DATA_NAMES = ['风', 'feng', '@feng'];

/** 拷产物加两次起应用；每次起应用的上限由 launchApp 另算，这里只管拷和查的时间。 */
const MOVE_TEST_TIMEOUT_MS = 8 * 60_000;

interface PortableRecordProbe {
  readonly firstOpenedAt?: string;
  readonly programRoot?: string;
  readonly welcomed?: boolean;
}

interface DebugProbe {
  readonly groupStates?: readonly {
    readonly groups?: readonly { readonly id: string }[];
  }[];
}

function readRecord(exeDir: string): PortableRecordProbe | null {
  const file = join(exeDir, '数据', '缓存', '便携状态.json');
  if (!existsSync(file)) return null;
  try {
    return JSON.parse(readFileSync(file, 'utf8')) as PortableRecordProbe;
  } catch {
    // 正在写的那一刻读到半份，下一轮再读。
    return null;
  }
}

function hasButlerGroup(electronApp: ElectronApplication): Promise<boolean> {
  return electronApp.evaluate(() => {
    const debug = (globalThis as typeof globalThis & { __fengAppDebug?: DebugProbe })
      .__fengAppDebug;
    return (debug?.groupStates ?? []).some((state) =>
      (state.groups ?? []).some((group) => group.id === 'group-butler'),
    );
  });
}

/** 应用关了以后基座和插件宿主还要一会儿才放开数据库文件，拷的时候碰上占用就等一等再拷。 */
async function copyWhenFree(from: string, to: string): Promise<void> {
  for (let attempt = 0; ; attempt += 1) {
    try {
      rmSync(to, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
      cpSync(from, to, { recursive: true });
      return;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (attempt >= 40 || (code !== 'EBUSY' && code !== 'EPERM')) throw error;
      await new Promise((done) => setTimeout(done, 500));
    }
  }
}

async function openAndCheck(exeDir: string, exeName: string): Promise<void> {
  const { electronApp, page } = await launchApp({
    useTempDataDir: false,
    productExePath: join(exeDir, exeName),
  });
  try {
    await expect(page.locator('.statusbar[data-connection="已连接"]')).toBeVisible();
    const userData = await electronApp.evaluate(({ app }) => app.getPath('userData'));
    expect(userData.toLowerCase(), 'Electron 的 userData 要在 exe 旁边的 数据\\缓存\\应用').toBe(
      join(exeDir, '数据', '缓存', '应用').toLowerCase(),
    );
    await expect
      .poll(() => hasButlerGroup(electronApp), { message: '管家群没出来', timeout: 60_000 })
      .toBe(true);
    // 打开记录写完才算这一次走完：首次启动建群、说第一句、跑体检之后写。
    await expect
      .poll(() => readRecord(exeDir)?.programRoot?.toLowerCase(), {
        message: '便携状态里的程序文件夹没更新成这一次的位置',
        timeout: 60_000,
      })
      .toBe(exeDir.toLowerCase());
  } finally {
    await electronApp.close();
  }
}

test('便携版搬家：换两个临时文件夹各打开一次，数据跟着走，%APPDATA% 不多东西', async () => {
  test.skip(productExe === undefined, '只在产物上跑：源码态的数据不跟 exe 走');
  test.setTimeout(MOVE_TEST_TIMEOUT_MS);
  const exe = productExe!;
  const exeName = parse(exe).base;
  const appDataDir = process.env['APPDATA'] ?? '';
  const appDataBefore = new Set(appDataDir === '' ? [] : readdirSync(appDataDir));

  // 甲：第一次打开。乙：带着甲的数据再打开；两份都只落系统临时目录。
  const first = mkdtempSync(join(tmpdir(), 'feng-e2e-搬家-甲-'));
  const tempDirs = [first];
  try {
    const second = mkdtempSync(join(tmpdir(), 'feng-e2e-搬家-乙-'));
    tempDirs.push(second);
    await copyWhenFree(dirname(exe), first);
    rmSync(join(first, '数据'), { recursive: true, force: true });

    await openAndCheck(first, exeName);
    const firstRecord = readRecord(first);
    expect(firstRecord?.welcomed, '第一次打开要建管家群、说第一句').toBe(true);
    // 程序生成的都在 数据\缓存\ 下面；数据文件夹第一层不另放东西。
    for (const sub of ['应用', '日志', '设置']) {
      expect(existsSync(join(first, '数据', '缓存', sub)), `数据\\缓存 下应当有 ${sub}`).toBe(true);
    }
    expect(existsSync(join(first, '数据', '缓存', '设置', 'settings.db'))).toBe(true);
    const outside = readdirSync(join(first, '数据')).filter(
      (name) => name !== '缓存' && name !== '我的',
    );
    expect(outside, '数据 第一层不该有缓存以外的程序文件').toEqual([]);

    await copyWhenFree(first, second);
    await openAndCheck(second, exeName);
    // 第一次打开的时间没变：用的是跟过来的那份数据，不是重新建的一份。
    expect(readRecord(second)?.firstOpenedAt).toBe(firstRecord?.firstOpenedAt);

    if (appDataDir !== '') {
      // 只认应用会用的名字（产品名、根包名、壳包名的作用域），别的软件同时建的文件夹不算。
      const added = readdirSync(appDataDir).filter(
        (name) => !appDataBefore.has(name) && APP_DATA_NAMES.includes(name),
      );
      expect(added, '%APPDATA% 下不该多出应用的文件夹').toEqual([]);
    }
  } finally {
    // 测试自己建的两份拷贝，跑完当场删；乙没建出来时也不漏掉甲。
    for (const dir of tempDirs) {
      rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 500 });
    }
  }
});
