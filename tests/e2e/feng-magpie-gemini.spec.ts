// 覆盖：apps/shell apps/ui/src/components/settings plugins/dispatch
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import { capturing, launchApp, shotOutputDir } from './helpers/appWindow';

test('风那一块「接进 Magpie」：复制位置时按风的家写好插件文件夹', async () => {
  const home = mkdtempSync(join(tmpdir(), 'feng-magpie-e2e-'));
  let electronApp: Awaited<ReturnType<typeof launchApp>>['electronApp'] | undefined;
  try {
    const launched = await launchApp({ env: { FENG_HOME: home } });
    electronApp = launched.electronApp;
    const { page } = launched;
    await expect(page.locator('.statusbar[data-connection="已连接"]')).toBeVisible();
    await page.keyboard.press('Control+Comma');
    await expect(page.getByRole('dialog', { name: '设置' })).toBeVisible();

    const row = page.locator('[data-settings-key="dispatch.feng.magpie"]');
    await row.scrollIntoViewIfNeeded();
    await expect(row).toBeVisible();
    await row.getByRole('button', { name: '复制位置' }).click();
    await expect(row.getByRole('status')).toContainText('已复制');

    const agent = join(home, 'Magpie插件', 'feng.agent.js');
    await expect.poll(() => existsSync(agent)).toBe(true);
    const text = readFileSync(agent, 'utf8');
    expect(text).toContain(`config: ${JSON.stringify(`${home.replace(/\\/g, '/')}/设置.json`)}`);
    expect(existsSync(join(home, 'Magpie插件', 'package.json'))).toBe(true);
    const copied = await electronApp.evaluate(({ clipboard }) => clipboard.readText());
    expect(copied).toBe(join(home, 'Magpie插件'));

    // 同一页的 Gemini 网页版：没交过题时讲清用途和第一步；这里不点开窗口，测试不连谷歌。
    const gemini = page.getByTestId('settings-gemini-web');
    await gemini.scrollIntoViewIfNeeded();
    await expect(gemini.getByRole('status')).toContainText('登录谷歌账号');
    await expect(gemini.getByRole('button', { name: '打开 Gemini 窗口' })).toBeVisible();
    if (capturing('成员接入')) {
      await page.screenshot({ path: join(shotOutputDir(), '成员接入.png') });
    }
  } finally {
    if (electronApp) await electronApp.close();
    rmSync(home, { recursive: true, force: true });
  }
});
