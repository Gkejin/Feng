// 覆盖：plugins/dispatch plugins/memory apps/ui/src/components/settings
import { copyFileSync, mkdtempSync, rmSync } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import {
  launchApp,
  prepareShot,
  shotFileName,
  capturing,
  shotOutputDir,
} from './helpers/appWindow';
import { REAL_DISPATCH_CONFIG } from './helpers/realFiles.mjs';

const CONNECTED = '.statusbar[data-connection="已连接"]';

/**
 * 记忆的几项搬进了记忆页右上角「设置」（a360984）：总设置页搜得到，结果行写「在记忆页 › 设置」，
 * 点了打开记忆页设置面板并定位到那一项。回那一项的外框。
 */
async function openMemorySetting(page: Page, query: string, key: string) {
  await page.getByTestId('settings-search').fill(query);
  const hit = page.getByTestId('settings-moved-hit').filter({ hasText: query }).first();
  await expect(hit).toContainText('在记忆页 › 设置');
  await hit.click();
  const field = page.locator(`[data-testid="plugin-settings-memory"] [data-settings-key="${key}"]`);
  await expect(field).toBeVisible();
  return field;
}

async function openSettingsAndWait(page: Page): Promise<void> {
  await expect(page.locator(CONNECTED)).toBeVisible();
  await page.keyboard.press('Control+Comma');
  await expect(page.getByRole('dialog', { name: '设置' })).toBeVisible();
  await expect(page.locator('[data-settings-key="reading.fontSize"]')).toBeVisible();
}

test('设置页：按名称搜索命中后滚动定位并闪一下', async () => {
  const { electronApp, page } = await launchApp();
  try {
    await openSettingsAndWait(page);
    await page.getByTestId('settings-search').fill('字号');
    const field = page.locator('[data-settings-key="reading.fontSize"]');
    await expect(field).toHaveClass(/is-flash/);
    await expect(field).toBeInViewport();
    await expect(page.getByTestId('settings-match-count')).toBeVisible();
    // 搜索时只留命中的项和所在小节，别的收起；清空搜索全回来（2026-12-14 真机走查）。
    await expect(page.locator('[data-settings-key="update.mode"]')).toHaveCount(0);
    await expect(page.getByTestId('settings-danger-zone')).toHaveCount(0);
    await expect(page.getByTestId('settings-usage-entry')).toHaveCount(0);
    await page.getByTestId('settings-search-clear').click();
    await expect(page.locator('[data-settings-key="update.mode"]')).toHaveCount(1);
    await expect(page.getByTestId('settings-danger-zone')).toBeVisible();
    await expect(field).toBeVisible();
  } finally {
    await electronApp.close();
  }
});

test('设置页：按别名搜索命中「看不清」也定位到字号', async () => {
  const { electronApp, page } = await launchApp();
  try {
    await openSettingsAndWait(page);
    await page.getByTestId('settings-search').fill('看不清');
    const field = page.locator('[data-settings-key="reading.fontSize"]');
    await expect(field).toHaveClass(/is-flash/);
    await expect(field).toBeInViewport();
  } finally {
    await electronApp.close();
  }
});

// 复审 R17：theme.custom 只在搜索索引里，搜它的别名以前显示「找到 1 项」页面却是空的。
test('设置页：搜「自定义主题」主题那块和「自己的主题」照样出来并定位', async () => {
  const { electronApp, page } = await launchApp();
  try {
    await openSettingsAndWait(page);
    await page.getByTestId('settings-search').fill('自定义主题');
    const field = page.locator('[data-settings-key="theme.custom"]');
    await expect(field).toBeVisible();
    await expect(field).toBeInViewport();
    await expect(page.locator('[data-settings-key="update.mode"]')).toHaveCount(0);
  } finally {
    await electronApp.close();
  }
});

test('设置页：无结果时给三条建议，点建议可命中', async () => {
  const { electronApp, page } = await launchApp();
  try {
    await openSettingsAndWait(page);
    await page.getByTestId('settings-search').fill('不存在的设置xyz');
    await expect(page.getByTestId('settings-no-result')).toBeVisible();
    await expect(page.locator('.settings-suggestion')).toHaveCount(3);
    await page.locator('.settings-suggestion').first().click();
    await expect(page.getByTestId('settings-no-result')).toHaveCount(0);
    await expect(page.locator('[data-settings-key="reading.fontSize"]')).toHaveClass(/is-flash/);
  } finally {
    await electronApp.close();
  }
});

test('设置页：深链 #/settings/<id> 直接打开并定位', async () => {
  const { electronApp, page } = await launchApp();
  try {
    await expect(page.locator(CONNECTED)).toBeVisible();
    await page.evaluate(() => {
      window.location.hash = '#/settings/theme';
    });
    await expect(page.getByRole('dialog', { name: '设置' })).toBeVisible();
    const field = page.locator('[data-settings-key="theme"]');
    await expect(field).toHaveClass(/is-flash/);
    await expect(field).toBeInViewport();
  } finally {
    await electronApp.close();
  }
});

test('设置页：Ctrl+, 打开设置、Ctrl+F 聚焦搜索；Ctrl+K 不占', async () => {
  const { electronApp, page } = await launchApp();
  try {
    await expect(page.locator(CONNECTED)).toBeVisible();
    await page.keyboard.press('Control+Comma');
    await expect(page.getByRole('dialog', { name: '设置' })).toBeVisible();
    await page.keyboard.press('Control+f');
    await expect(page.getByTestId('settings-search')).toBeFocused();
    await page.keyboard.press('Control+k');
    // 设置页不占、不拦 Ctrl+K：命令面板开在设置页上面（模态时设置页暂时退出读屏树），设置页还在；Esc 只关面板
    await expect(page.getByTestId('command-palette')).toBeVisible();
    await expect(page.getByRole('dialog', { name: '设置', includeHidden: true })).toHaveCount(1);
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('command-palette')).toHaveCount(0);
    await expect(page.getByRole('dialog', { name: '设置' })).toBeVisible();
  } finally {
    await electronApp.close();
  }
});

test('截图：设置页浅色 1280 与 1024', async () => {
  test.skip(!capturing('S09'), '设置 CAPTURE_UI_SHOTS=S09（或「第一期」）才截图');
  const directory = shotOutputDir();
  await mkdir(directory, { recursive: true });
  const { electronApp, page } = await launchApp();
  try {
    await openSettingsAndWait(page);
    for (const width of [1280, 1024]) {
      await prepareShot({ electronApp, page, theme: 'light', width });
      await expect(page.getByRole('dialog', { name: '设置' })).toBeVisible();
      await page.screenshot({ path: join(directory, shotFileName('设置页', 'light', width)) });
    }
  } finally {
    await electronApp.close();
  }
});

test('截图：S09r4 浅色 1280/1024、无结果、聚焦、开关打开', async () => {
  test.skip(!capturing('S09r4'), '设置 CAPTURE_UI_SHOTS=S09r4（或「第一期」）才截图');
  const directory = shotOutputDir();
  await mkdir(directory, { recursive: true });
  const { electronApp, page } = await launchApp();
  try {
    await openSettingsAndWait(page);
    for (const width of [1280, 1024]) {
      await prepareShot({ electronApp, page, theme: 'light', width });
      await expect(page.getByRole('dialog', { name: '设置' })).toBeVisible();
      await page.screenshot({ path: join(directory, shotFileName('设置页', 'light', width)) });
    }
    await prepareShot({ electronApp, page, theme: 'light', width: 1280 });
    await page.getByTestId('settings-search').fill('不存在的设置xyz');
    await expect(page.getByTestId('settings-no-result')).toBeVisible();
    await page.screenshot({ path: join(directory, '设置页-浅色-搜索无结果.png') });
    await page.getByTestId('settings-search-clear').click();
    await expect(page.getByTestId('settings-search')).toHaveValue('');
    await page.getByTestId('settings-search').focus();
    await expect(page.getByTestId('settings-search')).toBeFocused();
    await page.screenshot({ path: join(directory, '设置页-浅色-搜索框聚焦.png') });
    const share = await openMemorySetting(page, '跨群共享记忆', 'memory.shareAcrossGroups');
    const sw = share.locator('[role="switch"]');
    await sw.click();
    await expect(sw).toHaveAttribute('aria-checked', 'true');
    await page.screenshot({ path: join(directory, '记忆页设置-浅色-开关打开.png') });
  } finally {
    await electronApp.close();
  }
});

test('截图：S09r5 全套', async () => {
  test.skip(!capturing('S09r5'), '设置 CAPTURE_UI_SHOTS=S09r5（或「第一期」）才截图');
  const directory = shotOutputDir();
  await mkdir(directory, { recursive: true });
  const { electronApp, page } = await launchApp();
  try {
    await openSettingsAndWait(page);
    for (const theme of ['light', 'dark'] as const) {
      for (const width of [1280, 1024]) {
        await prepareShot({ electronApp, page, theme, width });
        await expect(page.getByRole('dialog', { name: '设置' })).toBeVisible();
        await page.screenshot({ path: join(directory, shotFileName('设置页', theme, width)) });
      }
    }
    await prepareShot({ electronApp, page, theme: 'light', width: 1280 });
    await page.evaluate(() => {
      const scroll = document.querySelector<HTMLElement>('.settings-page')!;
      scroll.scrollTop = scroll.scrollHeight;
    });
    await page.waitForTimeout(300);
    await page.screenshot({ path: join(directory, '设置页-浅色-滚到底.png') });

    await prepareShot({ electronApp, page, theme: 'light', width: 1280 });
    const rest = page.locator('[data-settings-key="dispatch.feng.rest"] [role="switch"]');
    await rest.scrollIntoViewIfNeeded();
    await rest.click();
    await expect(rest).toHaveAttribute('aria-checked', 'true');
    await page.screenshot({ path: join(directory, '设置页-浅色-定时休息打开.png') });

    await prepareShot({ electronApp, page, theme: 'light', width: 1280 });
    const loadField = await openMemorySetting(page, '新对话带上通用记忆', 'memory.loadRules');
    const load = loadField.locator('[role="switch"]');
    await expect(load).toHaveAttribute('aria-checked', 'false');
    await page.screenshot({ path: join(directory, '记忆页设置-浅色-加载记忆规则关.png') });
    await load.click();
    await expect(load).toHaveAttribute('aria-checked', 'true');
    await expect(
      page.locator('[data-testid="plugin-settings-memory"] [data-settings-key="memory.rulesPath"]'),
    ).not.toHaveClass(/settings-field-disabled/);
    await page.screenshot({ path: join(directory, '记忆页设置-浅色-加载记忆规则开.png') });

    await openSettingsAndWait(page);
    await prepareShot({ electronApp, page, theme: 'light', width: 1280 });
    await page.getByTestId('settings-search').fill('不存在的设置xyz');
    await expect(page.getByTestId('settings-no-result')).toBeVisible();
    await page.screenshot({ path: join(directory, '设置页-浅色-搜索无结果.png') });
    await page.getByTestId('settings-search-clear').click();
    await expect(page.getByTestId('settings-search')).toHaveValue('');
    await page.getByTestId('settings-search').focus();
    await expect(page.getByTestId('settings-search')).toBeFocused();
    await page.screenshot({ path: join(directory, '设置页-浅色-搜索框聚焦.png') });
  } finally {
    await electronApp.close();
  }
});

test('截图：S09r6 全套', async () => {
  test.skip(!capturing('S09r6'), '设置 CAPTURE_UI_SHOTS=S09r6（或「第一期」）才截图');
  const directory = shotOutputDir();
  await mkdir(directory, { recursive: true });
  // 测试和截图一律用临时副本，绝不写真的派活配置。
  const root = mkdtempSync(join(tmpdir(), 's09r6-shot-'));
  const config = join(root, '派活配置.json');
  copyFileSync(REAL_DISPATCH_CONFIG, config);
  let electronApp: Awaited<ReturnType<typeof launchApp>>['electronApp'] | undefined;
  try {
    const launched = await launchApp({
      env: { FENG_DISPATCH_CONFIG: config },
    });
    electronApp = launched.electronApp;
    const { page } = launched;
    await openSettingsAndWait(page);
    for (const theme of ['light', 'dark'] as const) {
      for (const width of [1280, 1024]) {
        await prepareShot({ electronApp, page, theme, width });
        await expect(page.getByRole('dialog', { name: '设置' })).toBeVisible();
        await page.screenshot({ path: join(directory, shotFileName('设置页', theme, width)) });
      }
    }
    await prepareShot({ electronApp, page, theme: 'light', width: 1280 });
    await page.evaluate(() => {
      const scroll = document.querySelector<HTMLElement>('.settings-page')!;
      scroll.scrollTop = scroll.scrollHeight;
    });
    await page.waitForTimeout(300);
    await page.screenshot({ path: join(directory, '设置页-浅色-滚到底.png') });

    await prepareShot({ electronApp, page, theme: 'light', width: 1280 });
    const rest = page.locator('[data-settings-key="dispatch.feng.rest"] [role="switch"]');
    await rest.scrollIntoViewIfNeeded();
    await rest.click();
    await expect(rest).toHaveAttribute('aria-checked', 'true');
    await page.screenshot({ path: join(directory, '设置页-浅色-定时休息打开.png') });

    await prepareShot({ electronApp, page, theme: 'light', width: 1280 });
    const loadField = await openMemorySetting(page, '新对话带上通用记忆', 'memory.loadRules');
    const load = loadField.locator('[role="switch"]');
    await expect(load).toHaveAttribute('aria-checked', 'false');
    await page.screenshot({ path: join(directory, '记忆页设置-浅色-加载记忆规则关.png') });
    await load.click();
    await expect(load).toHaveAttribute('aria-checked', 'true');
    await expect(
      page.locator('[data-testid="plugin-settings-memory"] [data-settings-key="memory.rulesPath"]'),
    ).not.toHaveClass(/settings-field-disabled/);
    await page.screenshot({ path: join(directory, '记忆页设置-浅色-加载记忆规则开.png') });

    await openSettingsAndWait(page);
    await prepareShot({ electronApp, page, theme: 'light', width: 1280 });
    await page.getByTestId('settings-search').fill('不存在的设置xyz');
    await expect(page.getByTestId('settings-no-result')).toBeVisible();
    await page.screenshot({ path: join(directory, '设置页-浅色-搜索无结果.png') });
    await page.getByTestId('settings-search-clear').click();
    await expect(page.getByTestId('settings-search')).toHaveValue('');
    await page.getByTestId('settings-search').focus();
    await expect(page.getByTestId('settings-search')).toBeFocused();
    await page.screenshot({ path: join(directory, '设置页-浅色-搜索框聚焦.png') });
  } finally {
    if (electronApp) await electronApp.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test('截图：S09r2 浅色 1280/1024、搜索无结果、搜索框聚焦', async () => {
  test.skip(!capturing('S09r2'), '设置 CAPTURE_UI_SHOTS=S09r2（或「第一期」）才截图');
  const directory = shotOutputDir();
  await mkdir(directory, { recursive: true });
  const { electronApp, page } = await launchApp();
  try {
    await openSettingsAndWait(page);
    for (const width of [1280, 1024]) {
      await prepareShot({ electronApp, page, theme: 'light', width });
      await expect(page.getByRole('dialog', { name: '设置' })).toBeVisible();
      await page.screenshot({ path: join(directory, shotFileName('设置页', 'light', width)) });
    }
    await prepareShot({ electronApp, page, theme: 'light', width: 1280 });
    await page.getByTestId('settings-search').fill('不存在的设置xyz');
    await expect(page.getByTestId('settings-no-result')).toBeVisible();
    await page.screenshot({ path: join(directory, '设置页-浅色-搜索无结果.png') });
    await page.getByTestId('settings-search').fill('');
    await page.getByTestId('settings-search').focus();
    await expect(page.getByTestId('settings-search')).toBeFocused();
    await page.screenshot({ path: join(directory, '设置页-浅色-搜索框聚焦.png') });
  } finally {
    await electronApp.close();
  }
});

test('截图：S10 已改、三级恢复、快照与危险区', async () => {
  test.skip(!capturing('S10'), '设置 CAPTURE_UI_SHOTS=S10（或「第一期」）才截图');
  const directory = shotOutputDir();
  await mkdir(directory, { recursive: true });
  // 真派活配置只读复制，测试里不写它。
  const root = mkdtempSync(join(tmpdir(), 's10-shot-'));
  const config = join(root, '派活配置.json');
  copyFileSync(REAL_DISPATCH_CONFIG, config);
  let electronApp: Awaited<ReturnType<typeof launchApp>>['electronApp'] | undefined;
  try {
    const launched = await launchApp({ env: { FENG_DISPATCH_CONFIG: config } });
    electronApp = launched.electronApp;
    const { page } = launched;
    await openSettingsAndWait(page);
    for (const theme of ['light', 'dark'] as const) {
      for (const width of [1280, 1024]) {
        await prepareShot({ electronApp, page, theme, width });
        await expect(page.getByRole('dialog', { name: '设置' })).toBeVisible();
        await page.screenshot({ path: join(directory, shotFileName('设置页', theme, width)) });
      }
    }

    await prepareShot({ electronApp, page, theme: 'light', width: 1280 });
    const sound = page.locator('[data-settings-key="notify.sound"] [role="switch"]');
    await sound.scrollIntoViewIfNeeded();
    await sound.click();
    await expect(page.getByTestId('settings-modified-notify.sound')).toBeVisible();
    await page.screenshot({ path: join(directory, '设置页-浅色-已改与三级恢复.png') });

    await page.getByTestId('settings-only-modified').click();
    await expect(page.getByTestId('settings-only-modified')).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    await page.screenshot({ path: join(directory, '设置页-浅色-只看我改过的.png') });
    await page.getByTestId('settings-only-modified').click();

    await page.evaluate(() => {
      const scroll = document.querySelector<HTMLElement>('.settings-page')!;
      scroll.scrollTop = scroll.scrollHeight;
    });
    await page.waitForTimeout(300);
    await page.screenshot({ path: join(directory, '设置页-浅色-危险区.png') });

    await page.getByTestId('settings-restore-all').click();
    await expect(page.getByTestId('settings-restore-bar')).toBeVisible();
    await page.screenshot({ path: join(directory, '设置页-浅色-全部恢复快照条.png') });
  } finally {
    if (electronApp) await electronApp.close();
    rmSync(root, { recursive: true, force: true });
  }
});
