// 覆盖：全部
import { expect, test, type Page } from '@playwright/test';
import { launchApp, setWindowWidth } from './helpers/appWindow';

async function noHorizontalScroll(page: Page): Promise<boolean> {
  return page.evaluate(
    () => document.documentElement.scrollWidth <= document.documentElement.clientWidth,
  );
}

test('1280 三栏并排，1024 右栏收抽屉，两档都不横滚', async () => {
  const { electronApp, page } = await launchApp();
  try {
    await expect(page.locator('.statusbar[data-connection="已连接"]')).toBeVisible();

    await setWindowWidth(electronApp, 1320);
    await expect(page.locator('.app')).toHaveAttribute('data-layout', 'wide');
    await expect(page.locator('.col-right')).toBeVisible();
    expect(await noHorizontalScroll(page)).toBe(true);

    await setWindowWidth(electronApp, 1040);
    await expect(page.locator('.app')).toHaveAttribute('data-layout', 'medium');
    await expect(page.locator('.app')).toHaveAttribute('data-drawer', 'closed');
    expect(await noHorizontalScroll(page)).toBe(true);

    const drawerButton = page.getByRole('button', { name: '等你处理，0 件' });
    await drawerButton.click();
    await expect(page.locator('.app')).toHaveAttribute('data-drawer', 'open');
    await page.keyboard.press('Escape');
    await expect(page.locator('.app')).toHaveAttribute('data-drawer', 'closed');
  } finally {
    await electronApp.close();
  }
});

test('空状态只给一个动作，发不出去时同屏写原因', async () => {
  const { electronApp, page } = await launchApp();
  try {
    await setWindowWidth(electronApp, 1320);
    await expect(page.locator('.app')).toHaveAttribute('data-layout', 'wide');
    // 第一次打开就有「主对话」：不用先建群，直接能打字。
    await expect(page.getByRole('heading', { name: '主对话', level: 2 })).toBeVisible();
    await expect(page.getByRole('textbox', { name: '消息输入框' })).toBeVisible();

    // 建一个没有成员的群：能看到群，但发不出去，原因换成「没有成员」。
    await page.evaluate(async () => {
      await (
        window.fengApp as unknown as {
          groupsCommand(payload: Record<string, unknown>): Promise<unknown>;
        }
      ).groupsCommand({ op: 'createGroup', id: 'g-empty', name: '空群', members: [] });
      // 已经有「主对话」时建群不会自己切过去：这里点名切到空群。
      await (
        window.fengApp as unknown as {
          groupsCommand(payload: Record<string, unknown>): Promise<unknown>;
        }
      ).groupsCommand({ op: 'switchGroup', groupId: 'g-empty' });
    });
    await expect(page.getByRole('heading', { name: '空群', level: 2 })).toBeVisible();
    await expect(page.getByRole('heading', { name: '这个帮手小组还没有成员' })).toBeVisible();
    const send = page.getByRole('button', { name: '发送' });
    await expect(send).toHaveAttribute('aria-disabled', 'true');
  } finally {
    await electronApp.close();
  }
});
