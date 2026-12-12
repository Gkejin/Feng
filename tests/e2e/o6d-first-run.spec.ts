// 覆盖：plugins/health plugins/memory plugins/memory/client/ui
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import { hostname } from 'node:os';
import {
  dismissMemoryHomeChoice,
  launchApp,
  prepareShot,
  setWindowWidth,
  shotFileName,
  shotOutputDir,
  SHOT_WIDTHS,
  THEMES,
} from './helpers/appWindow';

// 产物态只核状态不拍图：打包的 exe 隐藏窗口改过大小后，有时按 100% 缩放出帧（capturePage 拿到 1282×802，
// 不是 125% 缩放下的 1600×1000），截图一直等不到对的那一帧；源码态同样的步骤连拍 24 张全正常（2026-11-27 实测）。
// 给人看的截图在源码态拍，两边是同一份界面包。
const PRODUCT = process.env['FENG_E2E_EXE'] !== undefined;

async function capture(
  electronApp: Awaited<ReturnType<typeof launchApp>>['electronApp'],
  page: Awaited<ReturnType<typeof launchApp>>['page'],
  state: string,
): Promise<void> {
  if (PRODUCT) return;
  const dir = shotOutputDir();
  for (const width of SHOT_WIDTHS) {
    await setWindowWidth(electronApp, width);
    for (const theme of THEMES) {
      await prepareShot({ electronApp, page, theme, width });
      await page.screenshot({ path: join(dir, shotFileName(state, theme, width)) });
    }
  }
}

async function firstOpen(): Promise<{
  electronApp: Awaited<ReturnType<typeof launchApp>>['electronApp'];
  page: Awaited<ReturnType<typeof launchApp>>['page'];
  dataDir: string | undefined;
}> {
  const launched = await launchApp({ env: { FENG_FIRST_RUN: '1' } });
  await expect(pageOf(launched)).toHaveTitle('风');
  await expect(pageOf(launched).locator('[data-entry="app"]')).toContainText(
    '这台电脑上第一次打开',
    { timeout: 30_000 },
  );
  return launched;
}

function pageOf(launched: {
  page: Awaited<ReturnType<typeof launchApp>>['page'];
}): Awaited<ReturnType<typeof launchApp>>['page'] {
  return launched.page;
}

test('O6d 首次启动各状态截图', async () => {
  test.setTimeout(240_000);
  const scratch: string[] = [];
  try {
    const first = await firstOpen();
    // 先说话、再贴体检卡：等查完再拍，拍到的是人真会看到的那一屏，不是「还没体检」。
    // 查完没要管的会收成一行「可以干活」，有要管的整张卡写「查完」，两种都算查完了。
    await expect(first.page.locator('[data-entry="app"] [data-kind="health"]')).toContainText(
      /查完|可以干活/u,
      {
        timeout: 60_000,
      },
    );
    // 「我的」是空的：第一屏中栏顶上出记忆小卡（空白记忆已经建好）。拍下这一屏，再点「知道了」收起，后面几次打开就不再出。
    const choice = first.page.getByTestId('memory-home-choice');
    await expect(choice).toBeVisible();
    await expect(choice).toContainText('换用已有文件夹');
    await expect(choice).toContainText('知道了');
    await capture(first.electronApp, first.page, '首次打开');
    await choice.getByTestId('memory-home-blank').click();
    await expect(choice).toBeHidden();
    const dataDir = first.dataDir;
    await first.electronApp.close();

    if (dataDir !== undefined) {
      const second = await launchApp({
        useTempDataDir: false,
        env: { FENG_DATA_DIR: dataDir, FENG_FIRST_RUN: '1' },
      });
      try {
        await expect(second.page.locator('[data-entry="app"]')).toHaveCount(1);
        await capture(second.electronApp, second.page, '同一台电脑再打开');
      } finally {
        await second.electronApp.close();
      }

      writeFileSync(
        join(dataDir, '便携状态.json'),
        JSON.stringify({
          version: 1,
          firstOpenedAt: '2026-01-01T00:00:00.000Z',
          computerName: hostname(),
          programRoot: 'F:\\风',
          welcomed: true,
        }),
        'utf8',
      );
      const changed = await launchApp({
        useTempDataDir: false,
        env: { FENG_DATA_DIR: dataDir, FENG_FIRST_RUN: '1' },
      });
      try {
        await expect(changed.page.getByRole('button', { name: /上次在 F:/ })).toBeVisible();
        await capture(changed.electronApp, changed.page, '盘符变化');
      } finally {
        await changed.electronApp.close();
      }
    }

    const fault = await launchApp({ env: { FENG_FIRST_RUN: '1' } });
    try {
      await dismissMemoryHomeChoice(fault.page);
      const state = await fault.page.evaluate(() => window.fengApp.getPortableState());
      await fault.electronApp.evaluate(
        ({ BrowserWindow }, view) => {
          BrowserWindow.getAllWindows()[0]?.webContents.send('portable:state-changed', view);
        },
        {
          ...state,
          openKind: 'same-computer',
          startMenu: 'present',
          storageFault: {
            type: 'store/fault',
            code: 'EIO',
            reason: '盘读写出错',
            at: 1,
          },
        },
      );
      await expect(
        fault.page.getByRole('alert').filter({ hasText: '移动硬盘断开了' }),
      ).toBeVisible();
      await capture(fault.electronApp, fault.page, '停写横幅');
    } finally {
      await fault.electronApp.close();
    }

    const blocked = mkdtempSync(join(tmpdir(), 'pa-o6d-block-'));

    scratch.push(blocked);
    const filePath = join(blocked, '普通文件');
    writeFileSync(filePath, '不是文件夹', 'utf8');
    const blocker = await launchApp({
      useTempDataDir: false,
      env: { FENG_DATA_DIR: join(filePath, '数据') },
      skipConnectionWait: true,
    });
    try {
      await expect(blocker.page.getByRole('heading', { name: '数据存不进去' })).toBeVisible();
      await capture(blocker.electronApp, blocker.page, '数据存不进去');
    } finally {
      await blocker.electronApp.close();
    }
  } finally {
    for (const dir of scratch.splice(0)) {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});
