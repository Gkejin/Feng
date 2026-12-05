// 覆盖：全部
import { copyFileSync, mkdtempSync, rmSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { mkdir } from 'node:fs/promises';
import {
  launchApp,
  prepareShot,
  shotFileName,
  capturing,
  shotOutputDir,
} from './helpers/appWindow';
import { REAL_DISPATCH_CONFIG } from './helpers/realFiles.mjs';

const CONNECTED = '.statusbar[data-connection="已连接"]';

function tempDispatchConfig(): { root: string; config: string } {
  const root = mkdtempSync(join(tmpdir(), 's11-bad-'));
  const config = join(root, '派活配置.json');
  copyFileSync(REAL_DISPATCH_CONFIG, config);
  return { root, config };
}

async function open(page: Page): Promise<void> {
  await expect(page.locator(CONNECTED)).toBeVisible();
  await page.keyboard.press('Control+Comma');
  await expect(page.getByRole('dialog', { name: '设置' })).toBeVisible();
  await expect(page.locator('[data-settings-key="notify.quietHours"]')).toBeVisible();
}

test('S11：失焦只拦坏的那一项，摘要能定位，别项照常生效', async () => {
  const { root, config } = tempDispatchConfig();
  let electronApp: Awaited<ReturnType<typeof launchApp>>['electronApp'] | undefined;
  try {
    const launched = await launchApp({ env: { FENG_DISPATCH_CONFIG: config } });
    electronApp = launched.electronApp;
    await open(launched.page);
    const page = launched.page;

    // 明暗选项只露中文，存储值仍是 light/dark/system。
    await expect(page.locator('[data-settings-key="theme"] [role="radio"]')).toHaveText([
      '浅色',
      '深色',
      '跟随系统',
    ]);
    await expect(page.locator('[data-settings-key="notify.mode"] [role="radio"]')).toHaveText([
      '从不',
      '在后台时',
      '总是',
    ]);
    await expect(page.locator('[data-settings-key="reading.lineFocus"] option')).toHaveText([
      '关',
      '1 行',
      '3 行',
      '5 行',
    ]);
    await expect(page.getByTestId('settings-segment-theme-system')).toHaveAttribute(
      'aria-checked',
      'true',
    );
    await expect(page.getByText('危险动作先拦下')).toBeVisible();
    await expect(page.getByText('删文件、改系统这类动作先问你')).toBeVisible();
    await expect(page.locator('[data-settings-key="security.mode"] [role="switch"]')).toBeVisible();
    await expect(page.locator('[data-settings-key="notify.quietHours"]')).not.toContainText('off');

    // 好项照常写盘。
    const sound = page.locator('[data-settings-key="notify.sound"] [role="switch"]');
    await sound.click();
    await expect(sound).toHaveAttribute('aria-checked', 'false');
    await expect
      .poll(() => page.evaluate(() => window.fengApp.getSettings()))
      .toMatchObject({ values: { 'notify.sound': false } });

    // 免打扰开起来，填坏值再失焦：只拦它自己。
    const quiet = page.locator('[data-settings-key="notify.quietHours"]');
    await quiet.locator('[role="switch"]').click();
    const start = page.getByTestId('settings-quiet-start');
    const end = page.getByTestId('settings-quiet-end');
    await expect(start).toHaveValue('22:00');
    await expect(end).toHaveValue('08:00');
    await start.fill('25:00');
    await start.blur();
    await expect(quiet.getByText('时刻写成 22:00 这样')).toBeVisible();
    await expect(start).toHaveAttribute('aria-invalid', 'true');
    await expect(end).not.toHaveAttribute('aria-invalid', 'true');
    const after = await page.evaluate(() => window.fengApp.getSettings());
    expect(after.values['notify.quietHours']).toBe('22:00-08:00');
    expect(after.values['notify.sound']).toBe(false);

    // 结束时刻单独判坏，不影响开始时刻。
    await start.fill('22:00');
    await start.blur();
    await end.fill('8:99');
    await end.blur();
    await expect(end).toHaveAttribute('aria-invalid', 'true');
    await expect(start).not.toHaveAttribute('aria-invalid', 'true');

    // 改回好值，两个框的红字都撤掉，配置写成同一个时段格式。
    await start.fill('22:30');
    await start.blur();
    await end.fill('07:30');
    await end.blur();
    await expect(quiet.getByText('时刻写成 22:00 这样')).toHaveCount(0);
    await expect(start).not.toHaveAttribute('aria-invalid', 'true');
    await expect
      .poll(() => page.evaluate(() => window.fengApp.getSettings()))
      .toMatchObject({ values: { 'notify.quietHours': '22:30-07:30' } });
  } finally {
    if (electronApp) await electronApp.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test('S11：启动读到坏值时两处出横幅，定位后写清读到什么、现在用什么', async () => {
  const { root, config } = tempDispatchConfig();
  let first: Awaited<ReturnType<typeof launchApp>>['electronApp'] | undefined;
  let second: Awaited<ReturnType<typeof launchApp>>['electronApp'] | undefined;
  try {
    const launched = await launchApp({ env: { FENG_DISPATCH_CONFIG: config } });
    first = launched.electronApp;
    await expect(launched.page.locator(CONNECTED)).toBeVisible();
    const dataDir = launched.dataDir;
    expect(dataDir).toBeTruthy();
    await first.close();
    first = undefined;

    // 直接改临时库，绕过写盘校验，模拟上一版留下的坏值。
    const db = new DatabaseSync(join(dataDir!, 'settings.db'));
    db.prepare(
      'INSERT INTO settings(key, value, default_value_at_version, updated_at) VALUES(?, ?, ?, ?) ' +
        'ON CONFLICT(key) DO UPDATE SET value = excluded.value',
    ).run('notify.quietHours', '"25:00"', '"off"', Date.now());
    db.close();

    const again = await launchApp({
      useTempDataDir: false,
      env: {
        FENG_DISPATCH_CONFIG: config,
        FENG_DATA_DIR: dataDir!,
      },
    });
    second = again.electronApp;
    await expect(again.page.locator('.app-settings-banner')).toContainText(
      '有 1 项设置读出来不对，已退回上次能用的值',
    );
    // 按钮写设置项的名字：好几项时并排一串「定位」分不清哪个对哪项。
    const locateButton = again.page
      .locator('.app-settings-banner')
      .getByRole('button', { name: '免打扰' });
    await expect(locateButton).toBeVisible();
    await locateButton.click();
    await expect(again.page.getByRole('dialog', { name: '设置' })).toBeVisible();
    const quiet = again.page.locator('[data-settings-key="notify.quietHours"]');
    await quiet.evaluate((el) => el.scrollIntoView({ block: 'center' }));
    const text = await pageText(quiet);
    expect(text).toContain('刚才读到的是 25:00');
    expect(text).toContain('现在用的是');
  } finally {
    if (first) await first.close();
    if (second) await second.close();
    rmSync(root, { recursive: true, force: true });
  }
});

async function pageText(locator: { textContent(): Promise<string | null> }): Promise<string> {
  return (await locator.textContent()) ?? '';
}

test('截图：S11 坏值、摘要与中文控件', async () => {
  test.skip(!capturing('S11'), '设置 CAPTURE_UI_SHOTS=S11（或「第一期」）才截图');
  const directory = shotOutputDir();
  await mkdir(directory, { recursive: true });
  const { root, config } = tempDispatchConfig();
  let electronApp: Awaited<ReturnType<typeof launchApp>>['electronApp'] | undefined;
  try {
    const launched = await launchApp({ env: { FENG_DISPATCH_CONFIG: config } });
    electronApp = launched.electronApp;
    await open(launched.page);
    const page = launched.page;
    for (const theme of ['light', 'dark'] as const) {
      for (const width of [1280, 1024]) {
        await prepareShot({ electronApp, page, theme, width });
        await page.screenshot({ path: join(directory, shotFileName('设置页', theme, width)) });
      }
    }

    await prepareShot({ electronApp, page, theme: 'light', width: 1280 });
    const quiet = page.locator('[data-settings-key="notify.quietHours"]');
    await quiet.locator('[role="switch"]').click();
    const start = page.getByTestId('settings-quiet-start');
    await start.fill('25:00');
    await start.blur();
    await expect(quiet.getByText('时刻写成 22:00 这样')).toBeVisible();
    await page.screenshot({ path: join(directory, '设置页-浅色-坏值分框提示.png') });

    await page.getByTestId('settings-quiet-end').fill('08:30');
    await page.getByTestId('settings-quiet-end').blur();
    await page.screenshot({ path: join(directory, '设置页-浅色-时段双框.png') });

    await prepareShot({ electronApp, page, theme: 'light', width: 1280 });
    await page.locator('[data-settings-key="security.mode"]').scrollIntoViewIfNeeded();
    await page.screenshot({ path: join(directory, '设置页-浅色-中文控件与危险动作先拦下.png') });
  } finally {
    if (electronApp) await electronApp.close();
    rmSync(root, { recursive: true, force: true });
  }
});
