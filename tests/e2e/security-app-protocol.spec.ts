// 覆盖：plugins/sample-panel
import { expect, test } from '@playwright/test';
import { launchApp } from './helpers/appWindow';

test('app:// 只转发首页、静态资源和插件客户端目录', async () => {
  const { electronApp, page } = await launchApp({ samplePanel: true });
  try {
    await expect
      .poll(() => page.evaluate(() => window.fengApp.getHostStatus()))
      .toMatchObject({ connected: true });

    const index = await page.evaluate(async () => {
      const response = await fetch('app://local/index.html');
      return { status: response.status, text: await response.text() };
    });
    expect(index.status).toBe(200);
    expect(index.text).toContain('<div id="root"');

    const assetSrc = /src="([^"]+\.js)"/.exec(index.text)?.[1] ?? '';
    expect(assetSrc).not.toBe('');
    const assetStatus = await page.evaluate(async (src) => {
      const url = new URL(src, 'app://local/');
      return (await fetch(url.href)).status;
    }, assetSrc);
    expect(assetStatus).toBe(200);

    const pluginStatus = await page.evaluate(
      async () => (await fetch('app://local/plugins/sample-panel/client/index.mjs?v=1')).status,
    );
    expect(pluginStatus).toBe(200);

    const forbidden = await page.evaluate(async () => {
      const urls = [
        'app://local/version',
        'app://local/settings',
        'app://local/plugins/sample-panel/server/index.mjs',
        'app://local/plugins/sample-panel/client/C:/Windows/win.ini',
        'app://local/assets/%252e%252e/index.html',
      ];
      return Promise.all(urls.map(async (url) => [url, (await fetch(url)).status] as const));
    });
    expect(forbidden).toEqual([
      ['app://local/version', 403],
      ['app://local/settings', 403],
      ['app://local/plugins/sample-panel/server/index.mjs', 403],
      ['app://local/plugins/sample-panel/client/C:/Windows/win.ini', 403],
      ['app://local/assets/%252e%252e/index.html', 403],
    ]);
  } finally {
    await electronApp.close();
  }
});
