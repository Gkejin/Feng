// 覆盖：plugins/gemini-bridge apps/ui/src/components/settings
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { expect, test } from '@playwright/test';
import { launchApp } from './helpers/appWindow';

const SHOT_PATH =
  'C:/Users/ADMINI~1/AppData/Local/Temp/claude/e0bc6bce465864bb/f4a9b9cc-e842-4a42-944f-db2ed409a7e8/scratchpad/gemini设置节.png';

test('设置页「连接你的 Gemini」：标题、四步、两个按钮和状态一行都在，并截这一节', async () => {
  const { electronApp, page } = await launchApp();
  try {
    await page.setViewportSize({ width: 1440, height: 800 });
    await page.keyboard.press('Control+Comma');
    await expect(page.getByRole('dialog', { name: '设置' })).toBeVisible();

    const section = page.locator('[data-group="连接你的 Gemini"]');
    await section.scrollIntoViewIfNeeded();
    await expect(section).toBeVisible();

    await expect(section.getByRole('heading', { name: '连接你的 Gemini' })).toBeVisible();
    await expect(section.getByTestId('gb-steps').locator('li')).toHaveCount(4);
    await expect(section.getByTestId('gb-copy')).toBeVisible();
    await expect(section.getByTestId('gb-open-folder')).toBeVisible();

    mkdirSync(dirname(SHOT_PATH), { recursive: true });
    await section.screenshot({ path: SHOT_PATH });

    // 测试环境没有扩展：连接状态是 never，状态文字以「还没检测到 Chrome 扩展」开头。
    await expect(section.getByTestId('gb-status').locator('.gb-status-text')).toHaveText(
      /^还没检测到 Chrome 扩展/u,
    );
  } finally {
    await electronApp.close();
  }
});
