// 覆盖：全部
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import {
  launchApp,
  prepareShot,
  shotFileName,
  shotOutputDir,
  SHOT_WIDTHS,
  THEMES,
} from './helpers/appWindow';

test('截图：S29 命令面板 · 刚打开 / 筛选中 / 没有匹配 · 浅深两色 · 1280 与 1024', async () => {
  // 12 张图要走四组主题与宽度，单机连拍会超过默认 60 秒。
  test.setTimeout(300_000);
  const shotDir = shotOutputDir();
  const { electronApp, page } = await launchApp();
  try {
    await expect(page.locator('.statusbar[data-connection="已连接"]')).toBeVisible();
    for (const theme of THEMES) {
      for (const width of SHOT_WIDTHS) {
        await prepareShot({ electronApp, page, theme, width });

        await page.keyboard.press('Control+KeyK');
        await expect(page.getByTestId('command-palette')).toBeVisible();
        await page.screenshot({
          path: join(shotDir, shotFileName('命令面板-刚打开', theme, width)),
          animations: 'disabled',
        });

        await page.keyboard.type('设置');
        await expect(page.getByRole('option').first()).toBeVisible();
        await page.keyboard.press('ArrowDown');
        await page.screenshot({
          path: join(shotDir, shotFileName('命令面板-筛选中', theme, width)),
          animations: 'disabled',
        });

        await page.keyboard.press('Control+KeyA');
        await page.keyboard.type('清理缓存');
        await expect(page.getByText(/没找到和「清理缓存」有关的操作/)).toBeVisible();
        await page.screenshot({
          path: join(shotDir, shotFileName('命令面板-没有匹配', theme, width)),
          animations: 'disabled',
        });

        await page.keyboard.press('Escape');
        await expect(page.getByTestId('command-palette')).toBeHidden();
      }
    }
  } finally {
    await electronApp.close();
  }
});
