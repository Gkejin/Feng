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

    // 删除作品：回到作品列表，「⋯」里点「删除作品」，二次确认后不在列表里，底部提示条能撤销。
    await novel.getByRole('button', { name: '作品列表' }).click();
    const card = novel.locator('.novel-card').filter({ hasText: '测试长篇' });
    await expect(card).toHaveCount(1);
    await card.getByRole('button', { name: '「测试长篇」的操作' }).click();
    await card.getByRole('button', { name: '删除作品' }).click();
    const confirm = card.getByRole('group', { name: '确认删除「测试长篇」' });
    await expect(confirm).toContainText('7 天内能恢复');
    await confirm.getByRole('button', { name: '不删' }).click();
    await expect(confirm).toHaveCount(0);
    // 右键卡片也出同一个菜单。
    await card.click({ button: 'right' });
    await card.getByRole('button', { name: '删除作品' }).click();
    await card.getByRole('button', { name: '删除', exact: true }).click();
    await expect(novel.locator('.novel-card')).toHaveCount(0);
    // 提示条：整页比提示栈高一层，提示条就地出在作品列表下面。
    const notice = page.locator('.app-notice').filter({ hasText: '已删除「测试长篇」' });
    await expect(notice).toBeVisible();
    await notice.getByRole('button', { name: '撤销' }).click();
    await expect(notice).toHaveCount(0);
    await expect(novel.locator('.novel-card').filter({ hasText: '测试长篇' })).toHaveCount(1);

    // 复审 R13：关上提示条以后还能从列表底部的「最近删除」恢复。
    await card.click({ button: 'right' });
    await card.getByRole('button', { name: '删除作品' }).click();
    await card.getByRole('button', { name: '删除', exact: true }).click();
    await notice.getByRole('button', { name: '关上' }).click();
    await expect(notice).toHaveCount(0);
    const trash = novel.getByTestId('novel-trash');
    await trash.locator('summary', { hasText: '最近删除 · 1 部' }).click();
    const row = trash.getByRole('listitem').filter({ hasText: '测试长篇' });
    await expect(row).toContainText('7 天后彻底删除');
    await row.getByRole('button', { name: '恢复' }).click();
    await expect(novel.locator('.novel-card').filter({ hasText: '测试长篇' })).toHaveCount(1);
    await expect(trash).toHaveCount(0);
  } finally {
    await electronApp.close();
  }
});
