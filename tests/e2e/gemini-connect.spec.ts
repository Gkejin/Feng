// 覆盖：plugins/gemini-bridge apps/ui/src/components/settings
import { expect, test } from '@playwright/test';
import { launchApp } from './helpers/appWindow';

test('设置页「Gemini 网页版」：标题、四步、两个按钮和状态一行都在，并截这一节', async () => {
  const { electronApp, page } = await launchApp();
  try {
    await page.setViewportSize({ width: 1440, height: 800 });
    await page.keyboard.press('Control+Comma');
    await expect(page.getByRole('dialog', { name: '设置' })).toBeVisible();

    const section = page.locator('[data-group="Gemini 网页版"]');
    await section.scrollIntoViewIfNeeded();
    await expect(section).toBeVisible();

    await expect(section.getByRole('heading', { name: 'Gemini 网页版' })).toBeVisible();
    await expect(section.getByTestId('gb-steps').locator('li')).toHaveCount(4);
    await expect(section.getByTestId('gb-copy')).toBeVisible();
    await expect(section.getByTestId('gb-open-folder')).toBeVisible();

    await section.screenshot({ path: test.info().outputPath('gemini设置节.png') });

    // 给别的 AI 客户端接上（可选）默认收着：展开后两份配置都能复制，长路径也不撑宽这一节。
    const clients = section.getByTestId('gb-clients');
    await expect(clients).toBeVisible();
    await clients.locator('summary').click();
    await expect(section.getByTestId('gb-copy-json')).toBeEnabled();
    await expect(section.getByTestId('gb-copy-toml')).toBeEnabled();
    const configs = section.locator('.gb-config-text');
    await expect(configs.nth(0)).toContainText('mcpServers');
    await expect(configs.nth(0)).toContainText('gemini');
    await expect(configs.nth(1)).toHaveText(/^\[mcp_servers\.gemini\]/u);
    expect(await section.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
    await section.screenshot({ path: test.info().outputPath('gemini设置节-展开.png') });

    // 测试环境没有扩展：连接状态是 never，状态文字以「还没检测到 Chrome 扩展」开头。
    await expect(section.getByTestId('gb-status').locator('.gb-status-text')).toHaveText(
      /^还没检测到 Chrome 扩展/u,
    );
  } finally {
    await electronApp.close();
  }
});
