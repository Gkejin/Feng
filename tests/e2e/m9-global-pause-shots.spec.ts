// 覆盖：plugins/dispatch
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import { launchApp, prepareShot, shotFileName, SHOT_WIDTHS, THEMES } from './helpers/appWindow';

test('截图：S29b 全部暂停中 · 浅深两色 · 1280 与 1024', async () => {
  test.setTimeout(180_000);
  const shotDir = test.info().outputDir;
  await mkdir(shotDir, { recursive: true });
  const { electronApp, page } = await launchApp();
  try {
    await expect(page.locator('.statusbar[data-connection="已连接"]')).toBeVisible();
    for (const theme of THEMES) {
      for (const width of SHOT_WIDTHS) {
        await prepareShot({ electronApp, page, theme, width });
        const pause = page.getByRole('button', { name: '全部暂停', exact: true });
        if (await pause.isVisible()) {
          await pause.click();
        } else {
          await page.getByTestId('statusbar-more').click();
          await page
            .locator('.statusbar-more')
            .getByRole('button', { name: '全部暂停', exact: true })
            .click();
        }
        await expect(page.getByRole('button', { name: '全部继续', exact: true })).toBeVisible();
        await page.screenshot({
          path: join(shotDir, shotFileName('全部暂停中', theme, width)),
          animations: 'disabled',
        });
        await page.getByRole('button', { name: '全部继续', exact: true }).click();
        await expect(page.getByRole('button', { name: '全部暂停', exact: true })).toBeVisible();
        const notice = page.locator('.dispatch-pause-notice');
        await expect(notice).toBeVisible();
        await notice.getByRole('button', { name: '关上' }).click();
      }
    }
  } finally {
    await electronApp.close();
  }
});
