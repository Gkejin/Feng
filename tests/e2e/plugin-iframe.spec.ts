// 覆盖：plugins/sample-panel
import { expect, test } from '@playwright/test';
import { launchApp, setWindowWidth } from './helpers/appWindow';

test('插件面板在真 iframe 里显示，且摸不到宿主 window 与口令', async () => {
  const { electronApp, page } = await launchApp({ samplePanel: true });
  try {
    await expect(page.locator('.statusbar[data-connection="已连接"]')).toBeVisible();
    await setWindowWidth(electronApp, 1320);
    await expect(page.locator('.app')).toHaveAttribute('data-layout', 'wide');

    const frame = page.locator('iframe[title="示例面板"]').first();
    await expect(frame).toBeVisible();
    await expect(frame).toHaveAttribute('sandbox', 'allow-scripts');
    await expect(frame).not.toHaveAttribute('sandbox', /allow-same-origin/);

    const plugin = page.frameLocator('iframe[title="示例面板"]').first();
    await expect(plugin.getByText('示例面板已就绪')).toBeVisible();
    // HTML 里这段是空的：脚本真跑起来才会写入，验的是外链 .js 在 iframe 里执行。
    await expect(plugin.locator('#script-written')).toHaveText('脚本写入：示例面板脚本已运行');

    // 隔离断言留在测试侧：插件客户端自己不探测宿主内部。
    const frameHandle = await page.locator('iframe[title="示例面板"]').first().elementHandle();
    const child = await frameHandle?.contentFrame();
    expect(child).toBeDefined();
    const boundary = await child?.evaluate(() => {
      const api = (window as unknown as { fengApp?: unknown }).fengApp;
      return {
        hostApiVisible: api !== undefined,
        tokenVisible: JSON.stringify(api ?? null).includes('token'),
      };
    });
    expect(boundary).toEqual({ hostApiVisible: false, tokenVisible: false });

    // 宿主侧 JS 读不到沙箱帧的文档，插件 DOM 不在主界面上下文里。
    const readable = await page.evaluate(() => {
      const element = document.querySelector('iframe[title="示例面板"]');
      return element instanceof HTMLIFrameElement ? element.contentDocument !== null : true;
    });
    expect(readable).toBe(false);
  } finally {
    await electronApp.close();
  }
});
