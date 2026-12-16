// 覆盖：全部
// 产品走查截图：普通用户一路会看到的各个页面各拍一张，交给产品经理挑刺用。
// 平时不跑；设置 CAPTURE_UI_SHOTS=走查 才拍，PRODUCT_SHOTS_DIR 指定存到哪（不给就放用例输出目录）。
// CAPTURE_UI_SHOTS=走查,画布 时每张图同时导出同一刻的网页结构和样式，给设计画布当可编辑底稿。
import { copyFileSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { capturing, launchApp, prepareShot, shotOutputDir } from './helpers/appWindow';
import { exportPageHtml } from './helpers/exportHtml';
import { REAL_DISPATCH_CONFIG } from './helpers/realFiles.mjs';

const CONNECTED = '.statusbar[data-connection="已连接"]';
const MEMBER = { id: 'fake-member', label: '风' };

async function groups(page: Page, payload: Record<string, unknown>) {
  await page.evaluate(async (body) => {
    await window.fengApp.groupsCommand(body);
  }, payload);
}

test('走查截图：普通用户一路会看到的页面', async () => {
  test.skip(!capturing('走查'), '设置 CAPTURE_UI_SHOTS=走查 才截图');
  test.setTimeout(180_000);
  const directory = process.env['PRODUCT_SHOTS_DIR'] ?? shotOutputDir();
  mkdirSync(directory, { recursive: true });
  const root = mkdtempSync(join(tmpdir(), 'walkthrough-shot-'));
  const config = join(root, '派活配置.json');
  copyFileSync(REAL_DISPATCH_CONFIG, config);
  let electronApp: Awaited<ReturnType<typeof launchApp>>['electronApp'] | undefined;
  let step = 0;
  async function shot(page: Page, name: string) {
    step += 1;
    await prepareShot({ electronApp: electronApp!, page, theme: 'light', width: 1440 });
    const file = `${String(step).padStart(2, '0')}-${name}`;
    await page.screenshot({ path: join(directory, `${file}.png`), animations: 'disabled' });
    // 画布底稿：同一刻的结构和样式导出成网页，在设计画布上能直接改
    if (capturing('画布')) await exportPageHtml(page, directory, file);
  }
  try {
    // 照真用户第一次打开拍：自动建好「主对话」、说第一句、中栏顶上的记忆小卡这些首次启动的事都照常跑。
    const launched = await launchApp({
      env: { FENG_DISPATCH_CONFIG: config, FENG_FIRST_RUN: '1' },
    });
    electronApp = launched.electronApp;
    const { page } = launched;
    await expect(page.locator(CONNECTED)).toBeVisible();
    const memoryChoice = page.getByTestId('memory-home-choice');
    if (await memoryChoice.isVisible()) {
      await expect(memoryChoice).toContainText('换用已有文件夹');
      await expect(memoryChoice).toContainText('知道了');
    }
    await expect
      .poll(
        async () =>
          (await memoryChoice.isVisible()) ||
          (await page.getByRole('heading', { name: '主对话', exact: true }).isVisible()),
        { timeout: 30_000 },
      )
      .toBe(true);
    await shot(page, '第一次打开');
    if (await memoryChoice.isVisible()) {
      await page.getByTestId('memory-home-blank').click();
      await expect(memoryChoice).toBeHidden();
    }
    await expect(page.getByRole('heading', { name: '主对话', exact: true })).toBeVisible({
      timeout: 30_000,
    });
    await shot(page, '第一次打开-管家群');

    await groups(page, {
      op: 'createGroup',
      id: 'g-walk',
      name: '周末出行安排',
      members: [MEMBER],
    });
    // 当前群已经是自动建的「主对话」，新建的群要切过去才看得到。
    await groups(page, { op: 'switchGroup', groupId: 'g-walk' });
    const composer = page.getByRole('textbox', { name: '消息输入框' });
    await composer.fill('帮我把周五出发前要带的东西列个清单');
    await composer.press('Enter');
    await expect(page.getByText('帮我把周五出发前要带的东西列个清单').first()).toBeVisible();
    await shot(page, '发出第一句话');

    await page.locator('.session-item').first().click({ button: 'right' });
    await shot(page, '对话右键菜单');
    await page.keyboard.press('Escape');

    await page.keyboard.press('Control+K');
    await shot(page, '命令面板');
    await page.keyboard.press('Escape');

    await page.keyboard.press('Control+Comma');
    await expect(page.getByRole('dialog', { name: '设置' })).toBeVisible();
    await shot(page, '设置页');
    await page.keyboard.press('Escape');

    await page.getByTestId('open-memory-page').click();
    await shot(page, '记忆管理');
    await page.keyboard.press('Escape');

    await page.getByTestId('open-page-knowledge-main').click();
    await shot(page, '资料库');
    await page.getByTestId('plugin-page-back').click();

    await page.getByTestId('open-page-schedule-main').click();
    await shot(page, '定时任务');
  } finally {
    if (electronApp) await electronApp.close();
    rmSync(root, { recursive: true, force: true });
  }
});
