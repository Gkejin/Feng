// 覆盖：全部
import { copyFileSync, mkdtempSync, rmSync } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { launchApp, prepareShot, capturing, shotOutputDir } from './helpers/appWindow';
import { REAL_DISPATCH_CONFIG } from './helpers/realFiles.mjs';

const CONNECTED = '.statusbar[data-connection="已连接"]';
const FAKE = { id: 'fake-member', label: '假成员（M5）' };

async function groups(page: Page, payload: Record<string, unknown>) {
  await page.evaluate(async (body) => {
    await window.fengApp.groupsCommand(body);
  }, payload);
}

test('截图：S07d 深色 1280 四态', async () => {
  test.skip(!capturing('S07d'), '设置 CAPTURE_UI_SHOTS=S07d（或「第一期」）才截图');
  const directory = shotOutputDir();
  await mkdir(directory, { recursive: true });
  const root = mkdtempSync(join(tmpdir(), 's07d-shot-'));
  const config = join(root, '派活配置.json');
  copyFileSync(REAL_DISPATCH_CONFIG, config);
  let electronApp: Awaited<ReturnType<typeof launchApp>>['electronApp'] | undefined;
  try {
    const launched = await launchApp({ env: { FENG_DISPATCH_CONFIG: config } });
    electronApp = launched.electronApp;
    const { page } = launched;
    await expect(page.locator(CONNECTED)).toBeVisible();

    await prepareShot({ electronApp, page, theme: 'dark', width: 1280 });
    await page.screenshot({ path: join(directory, '深色-主界面-1280.png') });

    await groups(page, { op: 'createGroup', id: 'g-shot', name: '文档站重构', members: [FAKE] });
    const composer = page.getByRole('textbox', { name: '消息输入框' });
    await composer.fill('把导航重排一下');
    await composer.press('Enter');
    await expect(page.getByText('把导航重排一下').first()).toBeVisible();
    await prepareShot({ electronApp, page, theme: 'dark', width: 1280 });
    await page.screenshot({ path: join(directory, '深色-对话中-1280.png') });

    await composer.fill('o2-danger 把旧的构建目录清掉');
    await composer.press('Enter');
    await expect(page.locator('section.slip[data-approval-id]')).toBeVisible();
    await prepareShot({ electronApp, page, theme: 'dark', width: 1280 });
    await page.screenshot({ path: join(directory, '深色-审批卡-1280.png') });

    await page.keyboard.press('Control+Comma');
    await expect(page.getByRole('dialog', { name: '设置' })).toBeVisible();
    await expect(page.locator('[data-settings-key="reading.fontSize"]')).toBeVisible();
    await prepareShot({ electronApp, page, theme: 'dark', width: 1280 });
    await page.screenshot({ path: join(directory, '深色-设置页-1280.png') });
  } finally {
    if (electronApp) await electronApp.close();
    rmSync(root, { recursive: true, force: true });
  }
});
