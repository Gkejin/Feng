// 覆盖：plugins/dispatch
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import { launchApp, prepareShot, shotFileName, SHOT_WIDTHS, THEMES } from './helpers/appWindow';
import { turnOnReadOnly } from './helpers/readOnly';

test('截图：S29b2 禁止改文件中 · 浅深两色 · 1280 与 1024', async () => {
  test.setTimeout(180_000);
  const shotDir = test.info().outputDir;
  await mkdir(shotDir, { recursive: true });
  const { electronApp, page } = await launchApp();
  try {
    await expect(page.locator('.statusbar[data-connection="已连接"]')).toBeVisible();
    for (const theme of THEMES) {
      for (const width of SHOT_WIDTHS) {
        await prepareShot({ electronApp, page, theme, width });
        await turnOnReadOnly(page);
        await expect(page.getByRole('button', { name: '允许改文件', exact: true })).toBeVisible();
        const notice = page.locator('.dispatch-pause-notice');
        if (await notice.isVisible()) {
          await notice.getByRole('button', { name: '关上' }).click();
        }
        await page.screenshot({
          path: join(shotDir, shotFileName('禁止改文件中', theme, width)),
          animations: 'disabled',
        });
        await page.getByRole('button', { name: '允许改文件', exact: true }).click();
        await expect(page.getByRole('button', { name: '允许改文件', exact: true })).toBeHidden();
        const exitNotice = page.locator('.dispatch-pause-notice');
        if (await exitNotice.isVisible()) {
          await exitNotice.getByRole('button', { name: '关上' }).click();
        }
      }
    }
  } finally {
    await electronApp.close();
  }
});
