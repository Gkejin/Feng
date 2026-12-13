// 覆盖：plugins/sample-panel
import { expect, test } from '@playwright/test';
import { launchApp, setWindowWidth } from './helpers/appWindow';

test('示例插件面板随装卸出现和消失', async () => {
  const { electronApp, page } = await launchApp({ samplePanel: true });
  try {
    await setWindowWidth(electronApp, 1320);
    const panel = () => page.frameLocator('iframe[title="示例面板"]').first();
    await expect(panel().getByText('示例面板已就绪')).toBeVisible();

    for (let round = 0; round < 3; round += 1) {
      await page.evaluate(async () => {
        await window.fengApp.controlPlugin('plugin:unload', 'sample-panel');
      });
      await expect(page.locator('iframe[title="示例面板"]')).toHaveCount(0);

      await page.evaluate(async () => {
        await window.fengApp.controlPlugin('plugin:load', 'sample-panel');
      });
      await expect(panel().getByText('示例面板已就绪')).toBeVisible();
    }
  } finally {
    await electronApp.close();
  }
});
