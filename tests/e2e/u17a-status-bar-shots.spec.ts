// 覆盖：plugins/dispatch
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { launchApp, prepareShot, shotFileName, SHOT_WIDTHS, THEMES } from './helpers/appWindow';
import { turnOnReadOnly } from './helpers/readOnly';

type TestWindow = Window & {
  fengApp: Window['fengApp'] & {
    groupsCommand(payload: Record<string, unknown>): Promise<unknown>;
  };
};

async function groups(page: Page, payload: Record<string, unknown>): Promise<void> {
  await page.evaluate(async (body) => {
    await (window as unknown as TestWindow).fengApp.groupsCommand(body);
  }, payload);
}

async function clickAction(page: Page, name: string): Promise<void> {
  const direct = page.getByRole('button', { name, exact: true });
  if (await direct.isVisible()) {
    await direct.click();
    return;
  }
  // 「更多」菜单点完一项可能还开着：已开着就别再点，再点会把它关上
  const more = page.getByTestId('statusbar-more');
  if ((await more.isVisible()) && !(await page.locator('.statusbar-more').isVisible())) {
    await more.click();
  }
  await page.locator('.statusbar-more').getByRole('button', { name, exact: true }).click();
}

async function setState(page: Page, paused: boolean, readOnly: boolean): Promise<void> {
  if ((await page.getByRole('button', { name: '允许改文件', exact: true }).count()) > 0) {
    if (!readOnly) await clickAction(page, '允许改文件');
  } else if (readOnly) {
    await turnOnReadOnly(page);
  }
  if ((await page.getByRole('button', { name: '全部继续', exact: true }).count()) > 0) {
    if (!paused) await clickAction(page, '全部继续');
  } else if (paused) {
    await clickAction(page, '全部暂停');
  }
  if (paused) {
    await expect(page.locator('.dispatch-state').filter({ hasText: '已暂停' })).toBeVisible();
  }
  if (readOnly) {
    await expect(page.locator('.dispatch-state', { hasText: '已禁止改文件' })).toBeVisible();
  }
  const notice = page.locator('.dispatch-pause-notice');
  if (await notice.isVisible()) await notice.getByRole('button', { name: '关上' }).click();
}

test('截图：S29 状态栏四态 · 浅深两色 · 1280 与 1024 · 字放大 150% · 用量浮层', async () => {
  test.setTimeout(300_000);
  const shotDir = test.info().outputDir;
  await mkdir(shotDir, { recursive: true });
  const { electronApp, page } = await launchApp();
  try {
    await expect(page.locator('.statusbar[data-connection="已连接"]')).toBeVisible();
    await groups(page, {
      op: 'createGroup',
      id: 'g-u17a',
      name: '状态栏截图群',
      members: ['fake-member'],
    });
    await groups(page, {
      op: 'createSession',
      id: 's-u17a',
      groupId: 'g-u17a',
      appTitle: '状态栏截图',
    });

    const states = [
      { key: '平时', paused: false, readOnly: false },
      { key: '暂停中', paused: true, readOnly: false },
      { key: '已禁止改文件', paused: false, readOnly: true },
      { key: '两个都开', paused: true, readOnly: true },
    ];
    for (const theme of THEMES) {
      for (const width of SHOT_WIDTHS) {
        await prepareShot({ electronApp, page, theme, width });
        for (const state of states) {
          await setState(page, state.paused, state.readOnly);
          await page.screenshot({
            path: join(shotDir, shotFileName(`状态栏-${state.key}`, theme, width)),
            animations: 'disabled',
          });
        }
        await setState(page, false, false);
      }
    }

    await prepareShot({ electronApp, page, theme: 'light', width: 1280 });
    await setState(page, false, false);
    await page.locator('[data-kind="usage-trigger"]').click();
    await expect(page.locator('[data-kind="usage-popover"]')).toBeVisible();
    await page.screenshot({
      path: join(shotDir, '状态栏-用量浮层-浅色-1280.png'),
      animations: 'disabled',
    });
    await page.locator('[data-kind="usage-trigger"]').click();

    await page.evaluate(() => window.fengApp.patchSettings({ 'reading.fontSize': 150 }));
    await expect(page.getByTestId('statusbar-more')).toBeVisible();
    await setState(page, true, true);
    if (!(await page.locator('.statusbar-more').isVisible())) {
      await page.getByTestId('statusbar-more').click();
    }
    await expect(
      page.locator('.statusbar-more').getByRole('button', { name: '全部继续', exact: true }),
    ).toBeVisible();
    await expect(
      page.locator('.statusbar-more').getByRole('button', { name: '允许改文件' }),
    ).toBeVisible();
    await expect(
      page.locator('.statusbar-more').getByRole('button', { name: '用量', exact: true }),
    ).toBeVisible();
    await page.screenshot({
      path: join(shotDir, '状态栏-字放大150-浅色-1280.png'),
      animations: 'disabled',
    });
  } finally {
    await electronApp.close();
  }
});
