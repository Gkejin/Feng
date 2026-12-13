// 覆盖：全部
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import {
  SHOT_WIDTHS,
  THEMES,
  launchApp,
  prepareShot,
  shotFileName,
  shotOutputDir,
} from './helpers/appWindow';

// 早期里程碑的占位界面截图：CAPTURE_UI_SHOTS 写里程碑名（如 M2）才拍，存进用例输出目录。
const milestone = /^M\d+$/u.test(process.env['CAPTURE_UI_SHOTS'] ?? '');

test.describe('界面截图', () => {
  test.skip(!milestone, '设置 CAPTURE_UI_SHOTS=<里程碑，如 M2> 才截图');

  test('主窗口占位界面：浅色/深色 × 1280/1024', async () => {
    const shotDir = shotOutputDir();
    const { electronApp, page } = await launchApp({ samplePanel: false });
    try {
      await expect(page.locator('.statusbar[data-connection="已连接"]')).toBeVisible();
      await expect(page.getByText('没有已加载的插件面板')).toBeVisible();

      for (const theme of THEMES) {
        for (const width of SHOT_WIDTHS) {
          await prepareShot({ electronApp, page, theme, width });
          await page.screenshot({ path: join(shotDir, shotFileName('主窗口', theme, width)) });
        }
      }
    } finally {
      await electronApp.close();
    }
  });
});
