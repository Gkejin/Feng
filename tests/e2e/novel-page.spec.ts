// 覆盖：plugins/novel/client/ui
import { expect, test, type Locator } from '@playwright/test';
import { launchApp, setWindowWidth } from './helpers/appWindow';

/** 读一个元素算出来的字号（像素）。 */
async function fontPx(locator: Locator): Promise<number> {
  return await locator.evaluate((node) => Number.parseFloat(getComputedStyle(node).fontSize));
}

test('写小说：「新建作品」是带遮罩、够宽的弹窗，作品页字号按正常阅读大小', async () => {
  const { electronApp, page } = await launchApp();
  try {
    await expect(page.locator('.statusbar[data-connection="已连接"]')).toBeVisible();
    await setWindowWidth(electronApp, 1440);
    await page.getByTestId('open-page-novel-main').click();
    const novel = page.getByTestId('plugin-page-novel-main');
    await expect(novel.getByRole('heading', { name: '我的作品' })).toBeVisible();
    // 作品页：说明文字不小于 14，不再是 12 的小字（2026-12-14 真机走查）。
    expect(await fontPx(novel.getByText('还没有作品', { exact: false }))).toBeGreaterThanOrEqual(
      14,
    );

    await novel.getByRole('button', { name: '新建作品' }).click();
    const dialog = page.getByRole('dialog', { name: '新建作品' });
    await expect(dialog).toBeVisible();
    // 带暗色遮罩，弹窗够宽（不小于 560）。
    await expect(page.locator('.dialog-overlay')).toBeVisible();
    expect((await dialog.boundingBox())?.width ?? 0).toBeGreaterThanOrEqual(560);
    expect(await fontPx(dialog.getByText('书名'))).toBeGreaterThanOrEqual(14);
    // Esc 关得掉，焦点围栏在弹窗里。
    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);

    // 再开一次走完新建：写书名点创建，进到这部作品。
    await novel.getByRole('button', { name: '新建作品' }).click();
    await dialog.getByRole('textbox').first().fill('测试长篇');
    await dialog.getByRole('button', { name: '创建' }).click();
    await expect(dialog).toHaveCount(0);
    await expect(novel).toContainText('测试长篇');
  } finally {
    await electronApp.close();
  }
});
