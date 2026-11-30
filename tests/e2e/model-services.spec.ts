// 覆盖：全部
import { expect, test } from '@playwright/test';
import { launchApp, reviewShots } from './helpers/appWindow';

test('模型服务：搜得到，添加时存密钥只露末尾四位，删除前确认并连密钥一起删', async () => {
  const { electronApp, page } = await launchApp();
  try {
    await expect
      .poll(() => page.evaluate(() => window.fengApp.getHostStatus()))
      .toMatchObject({ connected: true });
    await page.keyboard.press('Control+Comma');
    await expect(page.getByRole('dialog', { name: '设置' })).toBeVisible();
    await page.getByPlaceholder('搜索设置').fill('API 密钥');
    const section = page.locator('[data-group="模型服务"]');
    await expect(section).toBeVisible();
    const shot = (subject: string, arrange?: () => Promise<void>) =>
      reviewShots({
        electronApp,
        page,
        screen: '模型服务',
        subject,
        ...(arrange === undefined ? {} : { arrange }),
      });
    // 换宽度后设置页会重排，每张拍前把这一组滚回视野里。
    const showSection = () => section.scrollIntoViewIfNeeded();
    await shot('模型服务-空', showSection);

    await section.getByRole('button', { name: '添加服务' }).click();
    const dialog = page.getByRole('dialog', { name: '添加模型服务' });
    await expect(dialog.getByRole('radio', { name: 'Anthropic' })).toHaveAttribute(
      'aria-checked',
      'true',
    );
    // 假密钥只在这台测试机的临时数据目录里加密保存，不联网、不发请求。
    await dialog.getByLabel('API 密钥').fill(['test', 'key', 'not', 'real', '9876'].join('-'));
    await shot('模型服务-添加');
    await dialog.getByRole('button', { name: '保存' }).click();
    await expect(dialog).toHaveCount(0);

    const row = section.getByRole('listitem').filter({ hasText: 'Anthropic' });
    await expect(row).toContainText('密钥已存 ····9876');
    await expect(row).toContainText('还没选模型');
    await expect(section.getByLabel('风用的模型')).toHaveValue('');
    await shot('模型服务-已加', showSection);

    await row.getByRole('button', { name: '删除' }).click();
    await row
      .getByRole('group', { name: '确认删除' })
      .getByRole('button', { name: '删除' })
      .click();
    await expect(section.getByRole('listitem')).toHaveCount(0);
  } finally {
    await electronApp.close();
  }
});
