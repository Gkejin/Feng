// 覆盖：全部
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test } from '@playwright/test';
import { launchApp } from './helpers/appWindow';

const repoRoot = fileURLToPath(new URL('../..', import.meta.url));

interface ShellPackage {
  readonly name?: string;
  readonly productName?: string;
}

test('运行数据落在仓库内，%APPDATA% 不新建应用目录', async () => {
  const appDataDir = process.env['APPDATA'];
  expect(appDataDir).toBeTruthy();

  // 应用名看 apps/shell/package.json 的 name 或 productName；
  // 再补上代码里 app.setName 设的「风」——Electron 默认 userData 会拿它建目录。
  const shellPackage = JSON.parse(
    readFileSync(join(repoRoot, 'apps', 'shell', 'package.json'), 'utf8'),
  ) as ShellPackage;
  const appNames = [shellPackage.name, shellPackage.productName, '风'].filter(
    (value): value is string => typeof value === 'string' && value !== '',
  );

  const existedBefore = new Map(
    appNames.map((name) => [name, existsSync(join(appDataDir!, name))]),
  );

  // 这次不设 FENG_DATA_DIR：跑真实开发态布局，验证数据确实落在仓库内。
  const { electronApp, page } = await launchApp({ useTempDataDir: false });
  try {
    // 现有冒烟流程照跑一遍。
    await expect(page).toHaveTitle('风');
    await expect(page.getByRole('heading', { name: '风', exact: true })).toBeVisible();
    // 这里用的是真实开发态数据目录，群会落盘：有没有群都行，只认中栏起来了。
    // 没有群时中栏是空状态、没有输入框，所以认中栏本身。
    await expect(page.getByRole('region', { name: '对话', exact: true })).toBeVisible();
    await expect(page.locator('.statusbar[data-connection="已连接"]')).toBeVisible();

    // 删了能再生成的建在仓库内的 运行数据\缓存\ 下面。
    const cache = join(repoRoot, '运行数据', '缓存');
    for (const sub of ['应用', '日志']) {
      await expect
        .poll(() => existsSync(join(cache, sub)), {
          message: `运行数据\\缓存 下应当出现 ${sub} 子目录`,
        })
        .toBe(true);
    }
    // 删了就回不来的设置库写进 运行数据\设置\，不和缓存混在一起。
    await expect
      .poll(() => existsSync(join(repoRoot, '运行数据', '设置', 'settings.db')), {
        message: '运行数据\\设置 下应当有 settings.db',
      })
      .toBe(true);
    // 数据文件夹第一层只有 我的、设置、缓存 三块，外加应用启动自己写的 运行/（基座地址.json 这类
    // 运行时文件，每次启动重写、不算程序另放的东西）；除这些之外不在外面放东西。
    // 两个例外都有出处：
    //   私人词.txt —— 维护者本机的私人词表，2e0e8db 定在第一层、不进 Git（scripts/check-private-paths.mjs
    //     读的就是 运行数据/私人词.txt）；它不是程序另放的东西，是维护者自己放的。
    //   临时 —— 换版解压的工作目录（portable-update 的 tempRoot），用完即删；只允许空壳留着，
    //     里面有东西说明上次换版没收干净，仍算放错了。
    const dataRoot = join(repoRoot, '运行数据');
    const outside = readdirSync(dataRoot).filter((name) => {
      if (['我的', '设置', '缓存', '运行', '私人词.txt'].includes(name)) return false;
      if (name === '临时') return readdirSync(join(dataRoot, name)).length > 0;
      return true;
    });
    expect(outside, '运行数据 第一层只该有 我的、设置、缓存、运行').toEqual([]);

    // %APPDATA% 下没有新建以应用名字命名的文件夹：
    // 启动前没有的必须不出现，启动前已存在的（历史遗留）保持原样、不去动它。
    for (const [name, wasThere] of existedBefore) {
      expect(existsSync(join(appDataDir!, name)), `%APPDATA% 下不该新建 ${name}`).toBe(wasThere);
    }
  } finally {
    await electronApp.close();
  }
});
