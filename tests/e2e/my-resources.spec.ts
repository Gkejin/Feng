// 覆盖：plugins/my-resources/client/ui
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import {
  capturing,
  launchApp,
  prepareShot,
  setWindowWidth,
  shotOutputDir,
} from './helpers/appWindow';

/** 从今天往后推几天，写成日期框要的 YYYY-MM-DD（按本机日子）。 */
function dayFromToday(days: number): string {
  const at = new Date();
  at.setDate(at.getDate() + days);
  const month = String(at.getMonth() + 1).padStart(2, '0');
  const day = String(at.getDate()).padStart(2, '0');
  return `${String(at.getFullYear())}-${month}-${day}`;
}

test('我的资源：空状态、新增两条快到期的排前面、编辑、删除要二次确认', async () => {
  test.setTimeout(180_000);
  const { electronApp, page } = await launchApp();
  try {
    await expect(page.locator('.statusbar[data-connection="已连接"]')).toBeVisible();
    await setWindowWidth(electronApp, 1440);
    await page.getByTestId('open-page-my-resources-main').click();
    const view = page.getByTestId('plugin-page-my-resources-main');
    await expect(view.getByRole('heading', { name: '我的资源' })).toBeVisible();
    await expect(view.getByText('还没记任何资源')).toBeVisible();
    // 真机复测第 4 条：空状态那块跟页面同底色，不是一块白底方块。
    const emptyBg = await view
      .locator('.mr-state.is-empty')
      .evaluate((element) => getComputedStyle(element).backgroundColor);
    expect(emptyBg, '空状态不铺底色').toMatch(/^(transparent|rgba\(0, 0, 0, 0\))$/u);

    // 先记一条远的，再记一条两天后到期的。
    const add = async (name: string, date: string, kind: '续费日' | '到期日') => {
      await view.getByRole('button', { name: '新增资源' }).click();
      const dialog = page.getByRole('dialog', { name: '新增资源' });
      await expect(dialog).toBeVisible();
      // 真机复测第 4 条：一打开焦点在「名称」，不在右上角 ×（按回车不会把对话框关掉）。
      await expect(dialog.getByLabel('名称')).toBeFocused();
      await dialog.getByLabel('名称').fill(name);
      await dialog.getByLabel('日子是').selectOption({ label: kind });
      await dialog.getByLabel(/^(续费日|到期日)（可不填）$/u).fill(date);
      await dialog.getByRole('button', { name: '保存', exact: true }).click();
      await expect(dialog).toHaveCount(0);
    };
    await add('测试远的会员', dayFromToday(40), '续费日');
    await add('测试近的会员', dayFromToday(2), '到期日');

    const cards = view.locator('.mr-card');
    await expect(cards).toHaveCount(2);
    await expect(cards.first()).toContainText('测试近的会员');
    await expect(cards.first()).toContainText('2 天后到期');
    await expect(view.getByText('共 2 条，1 条快到期或日子已过')).toBeVisible();

    // 截图开关打开时（CAPTURE_UI_SHOTS=我的资源）三档宽度各拍一张，对着界面设计规范看留白和字号。
    if (capturing('我的资源')) {
      for (const width of [1024, 1440, 2048]) {
        await prepareShot({ electronApp, page, theme: 'light', width });
        await page.screenshot({ path: join(shotOutputDir(), `我的资源-${String(width)}.png`) });
      }
      await prepareShot({ electronApp, page, theme: 'light', width: 1440 });
    }

    // 编辑：改成暂停，排到后面去。
    await view.getByRole('button', { name: '编辑「测试近的会员」' }).click();
    const edit = page.getByRole('dialog', { name: '编辑「测试近的会员」' });
    await edit.getByRole('radio', { name: '暂停' }).check();
    await edit.getByRole('button', { name: '保存修改' }).click();
    await expect(edit).toHaveCount(0);
    await expect(cards.last()).toContainText('暂停中');

    // 删除：先取消，再确认。
    await view.getByRole('button', { name: '删除「测试远的会员」' }).click();
    const confirm = page.getByRole('dialog', { name: '删除「测试远的会员」' });
    await expect(confirm).toBeVisible();
    await confirm.getByRole('button', { name: '取消' }).click();
    await expect(cards).toHaveCount(2);
    await view.getByRole('button', { name: '删除「测试远的会员」' }).click();
    await confirm.getByRole('button', { name: '删除', exact: true }).click();
    await expect(confirm).toHaveCount(0);
    await expect(cards).toHaveCount(1);
  } finally {
    await electronApp.close();
  }
});
