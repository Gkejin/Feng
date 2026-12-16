// 覆盖：全部
import { copyFileSync, mkdtempSync, rmSync } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { launchApp, prepareShot, capturing, reviewShots, shotOutputDir } from './helpers/appWindow';
import { REAL_DISPATCH_CONFIG } from './helpers/realFiles.mjs';

const CONNECTED = '.statusbar[data-connection="已连接"]';

function tempDispatchConfig(): { root: string; config: string } {
  const root = mkdtempSync(join(tmpdir(), 's13-notify-'));
  const config = join(root, '派活配置.json');
  copyFileSync(REAL_DISPATCH_CONFIG, config);
  return { root, config };
}

async function open(page: Page): Promise<void> {
  await expect(page.locator(CONNECTED)).toBeVisible();
  await page.keyboard.press('Control+Comma');
  await expect(page.getByRole('dialog', { name: '设置' })).toBeVisible();
  await expect(page.locator('[data-settings-key="notify.mode"]')).toBeVisible();
}

test('S13：三段选择、说明与试发通道；总是不漏、从不不弹', async () => {
  const { root, config } = tempDispatchConfig();
  let electronApp: Awaited<ReturnType<typeof launchApp>>['electronApp'] | undefined;
  try {
    const launched = await launchApp({ env: { FENG_DISPATCH_CONFIG: config } });
    electronApp = launched.electronApp;
    await open(launched.page);
    const page = launched.page;
    const group = page.locator('[data-settings-key="notify.mode"]');
    await expect(group.getByRole('radio')).toHaveText(['从不', '在后台时', '总是']);
    // 说明放在名字的悬停提示里，不再挂灰色小字（走查第 81 条）；读屏经 aria-describedby 照旧念。
    const tip = (key: string) => page.locator(`[data-settings-key="${key}"] .settings-field-label`);
    await expect(tip('notify.mode')).toHaveAttribute('title', '在后台时：窗口不在最前面才弹');
    await expect(tip('notify.sound')).toHaveAttribute('title', '提醒时响一声');
    await expect(tip('notify.taskCompletion')).toHaveAttribute('title', '成员做完一件事时提醒你');
    await expect(tip('notify.quietHours')).toHaveAttribute('title', '这段时间里不弹也不响');
    await expect(
      page.locator('[data-settings-key="notify.mode"] .settings-field-description'),
    ).toHaveCount(0);
    await expect(page.getByTestId('settings-notify-try')).toHaveText('发一条试试');

    await page.getByTestId('settings-segment-notify.mode-always').click();
    await expect(page.getByTestId('settings-segment-notify.mode-always')).toHaveAttribute(
      'aria-checked',
      'true',
    );
    await page.getByTestId('settings-notify-try').click();
    await expect(page.getByTestId('settings-try-toast')).toHaveText('这是一条试试的提醒');
    await expect(page.getByTestId('settings-notify-result')).toContainText(
      '弹了系统通知，响了一声',
    );
    // 提示条过一会自己收起：每档拍前再发一次
    await reviewShots({
      electronApp,
      page,
      screen: 'S13',
      subject: 'S13-发一条试试',
      arrange: async () => {
        const button = page.getByTestId('settings-notify-try');
        await button.evaluate((node) => {
          node.scrollIntoView({ block: 'center' });
        });
        await button.click();
        await expect(page.getByTestId('settings-try-toast')).toBeVisible();
      },
    });

    await page.getByTestId('settings-segment-notify.mode-never').click();
    await page.getByTestId('settings-notify-try').click();
    await expect(page.getByTestId('settings-notify-result')).toContainText('没弹：设成了从不');
  } finally {
    if (electronApp) await electronApp.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test('截图：S13 通知组浅深两色 1280/1024', async () => {
  test.setTimeout(240_000);
  test.skip(!capturing('S13'), '设置 CAPTURE_UI_SHOTS=S13（或「第一期」）才截图');
  const directory = shotOutputDir();
  await mkdir(directory, { recursive: true });
  const { root, config } = tempDispatchConfig();
  let electronApp: Awaited<ReturnType<typeof launchApp>>['electronApp'] | undefined;
  try {
    const launched = await launchApp({ env: { FENG_DISPATCH_CONFIG: config } });
    electronApp = launched.electronApp;
    await open(launched.page);
    const page = launched.page;
    const states = [
      { name: '从不', segment: 'never' },
      { name: '在后台时', segment: 'background' },
      { name: '总是', segment: 'always' },
      { name: '免打扰开', segment: 'always', quiet: true },
    ];
    for (const theme of ['light', 'dark'] as const) {
      for (const width of [1280, 1024]) {
        for (const state of states) {
          await page.getByTestId('settings-segment-notify.mode-' + state.segment).click();
          const quiet = page.locator('[data-settings-key="notify.quietHours"] [role="switch"]');
          if (state.quiet && (await quiet.getAttribute('aria-checked')) === 'false')
            await quiet.click();
          if (!state.quiet && (await quiet.getAttribute('aria-checked')) === 'true')
            await quiet.click();
          await prepareShot({ electronApp, page, theme, width });
          await page
            .locator('[data-settings-key="notify.mode"]')
            .evaluate((el) => el.scrollIntoView({ block: 'center' }));
          await page.waitForTimeout(200);
          await page.screenshot({
            path: join(
              directory,
              '通知-' +
                state.name +
                '-' +
                (theme === 'light' ? '浅色' : '深色') +
                '-' +
                width +
                '.png',
            ),
          });
        }
      }
    }
  } finally {
    if (electronApp) await electronApp.close();
    rmSync(root, { recursive: true, force: true });
  }
});
