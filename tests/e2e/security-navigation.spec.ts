// 覆盖：plugins/sample-panel
import { expect, test } from '@playwright/test';
import { launchApp, setWindowWidth } from './helpers/appWindow';

test('页面内导航与新窗口被拦，当前页不被劫持', async () => {
  const { electronApp, page } = await launchApp();
  try {
    await expect(page.locator('.statusbar[data-connection="已连接"]')).toBeVisible();
    const before = await page.evaluate(() => location.href);
    const windowCount = electronApp.windows().length;

    await page.evaluate(() => {
      window.location.href = 'https://example.com';
    });
    await expect.poll(async () => page.evaluate(() => document.readyState)).toBe('complete');
    await expect.poll(async () => page.evaluate(() => location.href)).toBe(before);
    await expect
      .poll(async () =>
        page.evaluate(
          () => document.querySelector('.statusbar[data-connection="已连接"]') !== null,
        ),
      )
      .toBe(true);

    const blocked = await page.evaluate(() => window.open('https://example.com') === null);
    expect(blocked).toBe(true);
    await expect.poll(() => electronApp.windows().length).toBe(windowCount);
  } finally {
    await electronApp.close();
  }
});

test('整窗没有 CSP 违规报告', async () => {
  const { electronApp, page } = await launchApp({ samplePanel: true });
  const violations: string[] = [];
  try {
    await setWindowWidth(electronApp, 1320);
    page.on('console', (message) => {
      if (message.type() === 'error' && /Content Security Policy/i.test(message.text())) {
        violations.push(message.text());
      }
    });
    await expect(page.locator('.statusbar[data-connection="已连接"]')).toBeVisible();
    await expect(
      page.frameLocator('iframe[title="示例面板"]').first().getByText('示例面板已就绪'),
    ).toBeVisible();
    await expect
      .poll(async () => {
        const response = await page.evaluate(async () => {
          const result = await fetch('/index.html');
          return result.headers.get('content-security-policy') ?? '';
        });
        return response;
      })
      .toContain("object-src 'none'");
    expect(violations).toEqual([]);
  } finally {
    await electronApp.close();
  }
});
