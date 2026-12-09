// 覆盖：plugins/gemini-bridge apps/ui/src/components/settings
import { chmodSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { launchApp } from './helpers/appWindow';

const CONNECTED = '.statusbar[data-connection="已连接"]';

/** 左栏插件组的「Gemini 网页版」入口（连不上时读屏名后面带「，连接有问题」），点进它自己的整页。 */
async function openGeminiPage(page: Page) {
  await page
    .getByRole('list', { name: '插件入口' })
    .getByRole('button', { name: /^Gemini 网页版/u })
    .click();
  const section = page.getByTestId('gemini-connect');
  await expect(section).toBeVisible();
  return section;
}

/** 在数据目录里找「用完删掉会话」开关写的那个设置文件：<插件数据>/gemini-bridge/.连接器/设置.json。 */
function findKeepSettingsFile(root: string): string | null {
  for (const name of readdirSync(root)) {
    const full = join(root, name);
    if (!statSync(full).isDirectory()) continue;
    if (name === '.连接器') {
      const file = join(full, '设置.json');
      return statSync(file, { throwIfNoEntry: false })?.isFile() === true ? file : null;
    }
    const found = findKeepSettingsFile(full);
    if (found !== null) return found;
  }
  return null;
}

test('Gemini 网页版有自己的页：设置页里没有这一节，左栏进页六块都在', async () => {
  const { electronApp, page } = await launchApp();
  try {
    await page.setViewportSize({ width: 1440, height: 800 });
    await expect(page.locator(CONNECTED)).toBeVisible();

    // 设置已搬进 Gemini 自己的页（ee6b982）：总设置页里不再有这一节。
    await page.keyboard.press('Control+Comma');
    await expect(page.getByRole('dialog', { name: '设置' })).toBeVisible();
    await expect(page.locator('[data-settings-key="reading.fontSize"]')).toBeVisible();
    await expect(page.locator('[data-group="Gemini 网页版"]')).toHaveCount(0);
    await expect(page.getByTestId('gemini-connect')).toHaveCount(0);
    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog', { name: '设置' })).toHaveCount(0);

    const section = await openGeminiPage(page);
    // 六块：一句说明、状态一行、「用完删掉会话」开关、装扩展四步、给别的 AI 客户端接上、隐私说明。
    await expect(section.locator('.gb-lead')).toContainText('Chrome 扩展');
    await expect(section.getByTestId('gb-status').locator('.gb-status-text')).not.toBeEmpty();
    await expect(section.getByTestId('gb-keep-chats')).toBeVisible();
    await expect(section.getByTestId('gb-steps').first().locator('li')).toHaveCount(4);
    await expect(section.getByTestId('gb-clients')).toBeVisible();
    await expect(section.locator('.gb-note')).toContainText('gemini.google.com');
    await section.screenshot({ path: test.info().outputPath('gemini页.png') });

    // 给别的 AI 客户端接上（可选）默认收着：展开后两份配置都能复制，长路径也不撑宽这一页。
    const clients = section.getByTestId('gb-clients');
    await clients.locator('summary').click();
    await expect(section.getByTestId('gb-copy-json')).toBeEnabled();
    await expect(section.getByTestId('gb-copy-toml')).toBeEnabled();
    const configs = section.locator('.gb-config-text');
    await expect(configs.nth(0)).toContainText('mcpServers');
    await expect(configs.nth(0)).toContainText('gemini');
    await expect(configs.nth(1)).toHaveText(/^\[mcp_servers\.gemini\]/u);
    expect(await section.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  } finally {
    await electronApp.close();
  }
});

test('「用完删掉 Gemini 里的会话」默认开，翻了重开页还在；写不进去时翻回并出红字', async () => {
  const { electronApp, page, dataDir } = await launchApp();
  let file: string | null = null;
  try {
    await page.setViewportSize({ width: 1440, height: 800 });
    await expect(page.locator(CONNECTED)).toBeVisible();
    let section = await openGeminiPage(page);
    const keep = () => section.getByTestId('gb-keep-switch');

    await expect(keep()).toHaveAttribute('aria-checked', 'true');
    await keep().click();
    await expect(keep()).toHaveAttribute('aria-checked', 'false');
    await expect(keep()).toBeEnabled();
    await expect(section.getByTestId('gb-keep-error')).toHaveCount(0);

    // 重开页面：值从后台读回来，还是关着。
    await page.reload();
    await expect(page.locator(CONNECTED)).toBeVisible();
    section = await openGeminiPage(page);
    await expect(keep()).toHaveAttribute('aria-checked', 'false');

    // 把设置文件设成只读：读得到、写不进去，后台回 ok:false，开关翻回原样，出「没存上：」红字。
    expect(dataDir).toBeTruthy();
    file = findKeepSettingsFile(dataDir!);
    expect(file).not.toBeNull();
    chmodSync(file!, 0o444);
    await keep().click();
    await expect(section.getByTestId('gb-keep-error')).toContainText('没存上：');
    await expect(keep()).toHaveAttribute('aria-checked', 'false');
    await expect(keep()).toBeEnabled();
  } finally {
    // 只读的文件留着会让临时目录删不掉：收尾先改回可写。
    if (file !== null) chmodSync(file, 0o644);
    await electronApp.close();
  }
});
