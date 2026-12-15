// 覆盖：全部
import { expect, test } from '@playwright/test';
import { launchApp } from './helpers/appWindow';

test('插件命令失败会带着码和文案传到界面，不再吞成空列表', async () => {
  const { electronApp, page } = await launchApp();
  try {
    await expect
      .poll(() => page.evaluate(() => window.fengApp.getHostStatus()))
      .toMatchObject({ connected: true });

    // 失败按 requestId 回包：Promise 拒绝里带码，界面同时出顶部横幅，不吞成空列表。
    const failed = page.evaluate(() =>
      window.fengApp.controlPlugin('plugin:unload', 'not-installed'),
    );
    await expect(failed).rejects.toThrow(/PLUGIN_NOT_FOUND|不在清单/);

    const banner = page.locator('.app-command-banner');
    await expect(banner).toContainText('没能改插件开关：找不到这个插件，什么都没动。');
    await expect(banner).toContainText('检查插件设置');
    await expect(banner.getByRole('button', { name: '重试' })).toBeVisible();
    await expect(page.locator('[data-kind="no-plugin-panel"]')).toHaveCount(0);

    // 真机复测第 5 条：在插件中心手动关掉一个插件，不出「这次没打开插件 / 这次启动没开插件」卡。
    await page.evaluate(() => window.fengApp.patchSettings({ 'plugins.disabled': ['quick-memo'] }));
    await expect
      .poll(() =>
        page.evaluate(() =>
          window.fengApp.getSettings().then((view) => view.values['plugins.disabled']),
        ),
      )
      .toEqual(['quick-memo']);
    await expect(page.locator('[data-kind="no-plugin-panel"]')).toHaveCount(0);
  } finally {
    await electronApp.close();
  }
});
