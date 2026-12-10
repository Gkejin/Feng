// 覆盖：plugins/memory plugins/memory/client/ui apps/风
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test, type Page } from '@playwright/test';
import { launchApp, setWindowWidth } from './helpers/appWindow';

/**
 * 风改自己，没有源码的那一半：往数据文件夹里放插件和主题，不重启就能用上。
 * 插件第一次见到先不装，设置里打开开关才装，装上后改了界面文件自己换新；编号撞了内置的列出来说清。
 * 主题放进去在外观里选，改了文件几秒内换上；写错的列出来说清原因。
 * 端到端的数据目录是压平的：插件、主题文件夹直接在数据目录下面。
 */
const TEMPLATE = fileURLToPath(new URL('../../apps/风/技能/改风/插件模板', import.meta.url));
const THEME_TEMPLATE = fileURLToPath(
  new URL('../../apps/风/技能/改风/主题模板.css', import.meta.url),
);

// 数据文件夹里的插件那一行在插件中心整页里（b1c2f42 从设置页挪过去）。
async function openPluginCenter(page: Page) {
  await page.getByRole('button', { name: '插件中心' }).first().click();
  const center = page.getByTestId('plugin-center-page');
  await expect(center).toBeVisible();
  return center;
}

async function closePluginCenter(page: Page): Promise<void> {
  await page.getByTestId('plugin-page-back').click();
  await expect(page.getByTestId('plugin-center-page')).toHaveCount(0);
}

async function openSettings(page: Page) {
  await page.keyboard.press('Control+Comma');
  const settings = page.getByRole('dialog', { name: '设置' });
  await expect(settings).toBeVisible();
  return settings;
}

test('数据文件夹里的插件：先列出来等确认，打开就装上露出面板，改界面文件自己换新，关掉就卸下', async () => {
  test.setTimeout(240_000);
  const dataDir = mkdtempSync(join(tmpdir(), 'feng-user-plugin-'));
  const plugins = join(dataDir, '插件');
  try {
    mkdirSync(plugins, { recursive: true });
    cpSync(TEMPLATE, join(plugins, 'hello-panel'), { recursive: true });
    // 编号和内置插件撞了的，列出来说清，开关点不动。
    cpSync(TEMPLATE, join(plugins, 'memory'), { recursive: true });
    const clash = join(plugins, 'memory', 'package.json');
    writeFileSync(clash, readFileSync(clash, 'utf8').replaceAll('hello-panel', 'memory'), 'utf8');

    const { electronApp, page } = await launchApp({
      useTempDataDir: false,
      env: { FENG_DATA_DIR: dataDir },
    });
    try {
      await setWindowWidth(electronApp, 1440);
      await expect(page.getByText('数据文件夹里放进了新插件「你好面板」')).toBeVisible({
        timeout: 30_000,
      });
      await expect(page.locator('iframe[title="你好面板"]')).toHaveCount(0);

      const settings = await openPluginCenter(page);
      const row = settings.getByTestId('settings-user-plugin-hello-panel');
      await row.scrollIntoViewIfNeeded();
      await expect(row).toHaveAttribute('data-state', 'pending');
      const clashRow = settings.getByTestId('settings-user-plugin-memory');
      await expect(clashRow).toHaveAttribute('data-state', 'invalid');
      await expect(clashRow).toContainText('和内置插件撞了');
      await expect(clashRow.getByRole('switch')).toBeDisabled();
      await page.screenshot({ path: test.info().outputPath('插件中心-数据文件夹里的插件.png') });

      await row.getByRole('switch').click();
      await expect(row).toHaveAttribute('data-state', 'loaded', { timeout: 30_000 });
      await closePluginCenter(page);
      const frame = page.frameLocator('iframe[title="你好面板"]').first();
      await expect(frame.getByRole('heading', { name: '你好' })).toBeVisible({ timeout: 30_000 });
      await expect(frame.getByText(/现在是 \d/u)).toBeVisible();
      await expect(page.getByText('数据文件夹里放进了新插件')).toHaveCount(0);

      // 改了界面文件：不重启，面板自己换新。
      const html = join(plugins, 'hello-panel', 'client', 'index.html');
      writeFileSync(html, readFileSync(html, 'utf8').replace('<h1>你好</h1>', '<h1>改过了</h1>'));
      await expect(
        page
          .frameLocator('iframe[title="你好面板"]')
          .first()
          .getByRole('heading', { name: '改过了' }),
      ).toBeVisible({ timeout: 30_000 });

      const again = await openPluginCenter(page);
      const loadedRow = again.getByTestId('settings-user-plugin-hello-panel');
      await loadedRow.scrollIntoViewIfNeeded();
      await loadedRow.getByRole('switch').click();
      await expect(loadedRow).toHaveAttribute('data-state', 'pending', { timeout: 30_000 });
      await closePluginCenter(page);
      await expect(page.locator('iframe[title="你好面板"]')).toHaveCount(0, { timeout: 30_000 });
    } finally {
      await electronApp.close();
    }
  } finally {
    rmSync(dataDir, { recursive: true, force: true });
  }
});

test('数据文件夹里的主题：外观里选上就盖到界面上，改了文件几秒内换上，写错的说清原因', async () => {
  test.setTimeout(240_000);
  const dataDir = mkdtempSync(join(tmpdir(), 'feng-user-theme-'));
  const themes = join(dataDir, '主题');
  try {
    mkdirSync(themes, { recursive: true });
    const warm = join(themes, '暖纸.css');
    writeFileSync(warm, readFileSync(THEME_TEMPLATE, 'utf8'), 'utf8');
    writeFileSync(join(themes, '坏.css'), "@import url('x.css');\n", 'utf8');

    const { electronApp, page } = await launchApp({
      useTempDataDir: false,
      env: { FENG_DATA_DIR: dataDir },
    });
    try {
      await setWindowWidth(electronApp, 1440);
      await page.evaluate(() => window.fengApp.patchSettings({ theme: 'light' }));
      const settings = await openSettings(page);
      const field = settings.getByTestId('settings-user-themes');
      await field.scrollIntoViewIfNeeded();
      const choice = field.getByRole('combobox', { name: '自己的主题' });
      await expect(choice.locator('option', { hasText: '暖纸' })).toHaveCount(1);
      await expect(field).toContainText('「坏」用不了：不能用 @import');
      await choice.selectOption('暖纸');

      const root = page.locator('html');
      await expect(root).toHaveAttribute('data-theme-custom', '暖纸');
      const canvas = () =>
        page.evaluate(() =>
          getComputedStyle(document.documentElement).getPropertyValue('--c-canvas').trim(),
        );
      await expect.poll(canvas).toBe('#f1ebde');
      await page.screenshot({ path: test.info().outputPath('外观-自己的主题.png') });

      // 风改了主题文件：几秒内换上，不用重启。
      writeFileSync(warm, readFileSync(warm, 'utf8').replace('#f1ebde', '#eee6d3'), 'utf8');
      await expect.poll(canvas, { timeout: 15_000 }).toBe('#eee6d3');

      await choice.selectOption('');
      await expect(root).not.toHaveAttribute('data-theme-custom', /.+/u);
      await expect.poll(canvas).not.toBe('#eee6d3');
    } finally {
      await electronApp.close();
    }
  } finally {
    rmSync(dataDir, { recursive: true, force: true });
  }
});
