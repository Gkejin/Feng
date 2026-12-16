// 覆盖：apps/shell apps/ui/src/components/settings apps/ui/src/components/plugin-center plugins/dispatch
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import { capturing, launchApp, shotOutputDir } from './helpers/appWindow';

test('风那一块「Magpie 换模型」：复制位置时按风的家写好插件文件夹', async () => {
  const home = mkdtempSync(join(tmpdir(), 'feng-magpie-e2e-'));
  let electronApp: Awaited<ReturnType<typeof launchApp>>['electronApp'] | undefined;
  try {
    const launched = await launchApp({ env: { FENG_HOME: home } });
    electronApp = launched.electronApp;
    const { page } = launched;
    await expect(page.locator('.statusbar[data-connection="已连接"]')).toBeVisible();
    // Magpie 换模型的设置在插件中心它的详情里（走查 60）。
    await page.getByTestId('open-plugin-center').click();
    await page.getByTestId('plugin-center-open-magpie-agent').click();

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

    if (capturing('成员接入')) {
      await page.screenshot({ path: join(shotOutputDir(), '成员接入.png') });
    }
  } finally {
    if (electronApp) await electronApp.close();
    rmSync(home, { recursive: true, force: true });
  }
});
