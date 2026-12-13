// 覆盖：全部
import { copyFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { launchApp, reviewShots } from './helpers/appWindow';
import { REAL_DISPATCH_CONFIG } from './helpers/realFiles.mjs';

const CONNECTED = '.statusbar[data-connection="已连接"]';

/** 每次都把真配置复制到临时目录再指过去，测试不写用户的派活配置.json。 */
function tempDispatchConfig(): { root: string; config: string } {
  const root = mkdtempSync(join(tmpdir(), 's10-restore-'));
  const config = join(root, '派活配置.json');
  copyFileSync(REAL_DISPATCH_CONFIG, config);
  return { root, config };
}

async function open(page: Page): Promise<void> {
  await expect(page.locator(CONNECTED)).toBeVisible();
  await page.keyboard.press('Control+Comma');
  await expect(page.getByRole('dialog', { name: '设置' })).toBeVisible();
  await expect(page.locator('[data-settings-key="notify.sound"]')).toBeVisible();
}

test('S10：改了马上生效并留已改标记，计数与只看我改过的一致', async () => {
  const { root, config } = tempDispatchConfig();
  let electronApp: Awaited<ReturnType<typeof launchApp>>['electronApp'] | undefined;
  try {
    const launched = await launchApp({ env: { FENG_DISPATCH_CONFIG: config } });
    electronApp = launched.electronApp;
    await open(launched.page);
    const page = launched.page;
    const sound = page.locator('[data-settings-key="notify.sound"] [role="switch"]');
    await expect(sound).toHaveAttribute('aria-checked', 'true');
    await sound.click();
    await expect(sound).toHaveAttribute('aria-checked', 'false');
    await expect(page.getByTestId('settings-modified-notify.sound')).toHaveText('已改');
    await expect(page.getByTestId('settings-group-modified-通知')).toHaveText('本组已改 1 项');
    await expect(page.getByTestId('settings-only-modified')).toHaveText('只看我改过的 1');
    await expect
      .poll(() => page.evaluate(() => window.fengApp.getSettings()))
      .toMatchObject({ values: { 'notify.sound': false } });

    await page.getByTestId('settings-only-modified').click();
    await expect(page.getByTestId('settings-only-modified')).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    await expect(page.locator('[data-settings-key="notify.sound"]')).toHaveCount(1);
    await expect(page.locator('[data-settings-key="theme"]')).toHaveCount(0);
  } finally {
    if (electronApp) await electronApp.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test('S10：行尾、本组、全部三级恢复，快照能还原', async () => {
  const { root, config } = tempDispatchConfig();
  let electronApp: Awaited<ReturnType<typeof launchApp>>['electronApp'] | undefined;
  try {
    const launched = await launchApp({ env: { FENG_DISPATCH_CONFIG: config } });
    electronApp = launched.electronApp;
    await open(launched.page);
    const page = launched.page;

    // 行尾：只还原这一项，别的项不动。
    const sound = page.locator('[data-settings-key="notify.sound"] [role="switch"]');
    await sound.click();
    await expect(page.getByTestId('settings-restore-notify.sound')).toBeVisible();
    await page.getByTestId('settings-restore-notify.sound').click();
    await expect(sound).toHaveAttribute('aria-checked', 'true');
    await expect(page.getByTestId('settings-modified-notify.sound')).toHaveCount(0);

    // 本组：通知组两项一起回默认，外观组不动。
    await sound.click();
    const task = page.locator('[data-settings-key="notify.taskCompletion"] [role="switch"]');
    await task.click();
    await expect(page.getByTestId('settings-group-modified-通知')).toHaveText('本组已改 2 项');
    await page.getByTestId('settings-restore-group-通知').click();
    await expect(sound).toHaveAttribute('aria-checked', 'true');
    await expect(task).toHaveAttribute('aria-checked', 'true');
    await expect(page.getByTestId('settings-group-modified-通知')).toHaveCount(0);

    // 全部：先存快照再回默认，常驻条能一键还原回去。
    await sound.click();
    const all = page.getByTestId('settings-restore-all');
    await reviewShots({
      electronApp,
      page,
      screen: 'S10',
      subject: 'S10-页尾危险区',
      arrange: async () => {
        await all.evaluate((node) => {
          node.scrollIntoView({ block: 'center' });
        });
      },
    });
    await reviewShots({
      electronApp,
      page,
      screen: 'S10',
      subject: 'S10-页尾危险区-悬停',
      arrange: async () => {
        await all.evaluate((node) => {
          node.scrollIntoView({ block: 'center' });
        });
        await all.hover();
      },
    });
    await all.click();
    const bar = page.getByTestId('settings-restore-bar');
    await expect(bar).toBeVisible();
    // 正文说另存了一份，本机绝对路径只放悬停提示，不写进正文。
    await expect(bar).toContainText('已恢复全部默认，原来的设置另存了一份');
    await expect(bar).toContainText('还原');
    await reviewShots({
      electronApp,
      page,
      screen: 'S10',
      subject: 'S10-恢复全部之后',
      arrange: async () => {
        await bar.evaluate((node) => {
          node.scrollIntoView({ block: 'center' });
        });
      },
    });
    await expect(sound).toHaveAttribute('aria-checked', 'true');
    await page.getByTestId('settings-snapshot-restore').click();
    await expect(sound).toHaveAttribute('aria-checked', 'false');
    await expect(page.getByTestId('settings-modified-notify.sound')).toHaveText('已改');
  } finally {
    if (electronApp) await electronApp.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test('S10：改一项重启后仍在', async () => {
  const { root, config } = tempDispatchConfig();
  let first: Awaited<ReturnType<typeof launchApp>>['electronApp'] | undefined;
  let second: Awaited<ReturnType<typeof launchApp>>['electronApp'] | undefined;
  try {
    const launched = await launchApp({ env: { FENG_DISPATCH_CONFIG: config } });
    first = launched.electronApp;
    await open(launched.page);
    const font = launched.page.locator('[data-settings-key="reading.fontSize"] input');
    await font.fill('150');
    await font.blur();
    await expect(launched.page.getByTestId('settings-modified-reading.fontSize')).toHaveText(
      '已改',
    );

    const dataDir = launched.dataDir;
    expect(dataDir).toBeTruthy();
    await first.close();
    first = undefined;

    const again = await launchApp({
      useTempDataDir: false,
      env: {
        FENG_DISPATCH_CONFIG: config,
        FENG_DATA_DIR: dataDir!,
      },
    });
    second = again.electronApp;
    await open(again.page);
    await expect(again.page.locator('[data-settings-key="reading.fontSize"] input')).toHaveValue(
      '150',
    );
    await expect(again.page.getByTestId('settings-modified-reading.fontSize')).toHaveText('已改');
    // 字号归在「阅读」一组。
    await expect(again.page.getByTestId('settings-group-modified-阅读')).toHaveText(
      '本组已改 1 项',
    );
  } finally {
    if (first) await first.close();
    if (second) await second.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test('S10：无障碍自测——按钮有名、已改不只靠颜色、危险按钮焦点环在', async () => {
  const { root, config } = tempDispatchConfig();
  let electronApp: Awaited<ReturnType<typeof launchApp>>['electronApp'] | undefined;
  try {
    const launched = await launchApp({ env: { FENG_DISPATCH_CONFIG: config } });
    electronApp = launched.electronApp;
    await open(launched.page);
    const page = launched.page;
    const nameless = await page.locator('[role="dialog"] button').evaluateAll((buttons) =>
      buttons
        .filter((button) => {
          const label = button.getAttribute('aria-label')?.trim() ?? '';
          const title = button.getAttribute('title')?.trim() ?? '';
          const text = button.textContent?.trim() ?? '';
          const referenced = (button.getAttribute('aria-labelledby') ?? '')
            .split(/\s+/)
            .map((id) => document.getElementById(id)?.textContent?.trim() ?? '')
            .join(' ')
            .trim();
          return label === '' && title === '' && text === '' && referenced === '';
        })
        .map((button) => button.outerHTML.slice(0, 120)),
    );
    expect(nameless).toEqual([]);
    await expect(page.getByTestId('settings-only-modified')).toHaveAttribute(
      'aria-pressed',
      'false',
    );
    const danger = page.getByTestId('settings-restore-all');
    await danger.focus();
    const outline = await danger.evaluate((element) => getComputedStyle(element).outlineWidth);
    expect(outline).not.toBe('0px');
  } finally {
    if (electronApp) await electronApp.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test('S10：危险动作关掉后出常驻横幅，重新打开就撤', async () => {
  const { root, config } = tempDispatchConfig();
  let electronApp: Awaited<ReturnType<typeof launchApp>>['electronApp'] | undefined;
  try {
    const launched = await launchApp({ env: { FENG_DISPATCH_CONFIG: config } });
    electronApp = launched.electronApp;
    await open(launched.page);
    const page = launched.page;
    await page.evaluate(() => window.fengApp.patchSettings({ 'security.mode': 'off' }));
    const banner = page.getByText('危险动作现在不拦了，删文件、改系统都会直接做');
    await expect(banner.first()).toBeVisible();
    await expect(page.locator('.app-security-banner')).toHaveCount(1);
    await reviewShots({ electronApp, page, screen: 'S10', subject: 'S10-危险动作不拦了' });
    await page.locator('[role="dialog"]').getByRole('button', { name: '重新打开' }).click();
    await expect(
      page.locator('[role="dialog"]').getByText('危险动作现在不拦了，删文件、改系统都会直接做'),
    ).toHaveCount(0);
    await expect(page.locator('.app-security-banner')).toHaveCount(0);
  } finally {
    if (electronApp) await electronApp.close();
    rmSync(root, { recursive: true, force: true });
  }
});
