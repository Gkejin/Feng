// 覆盖：apps/ui/src/components apps/ui/src/components/settings apps/base
import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { launchApp, prepareShot, setWindowWidth } from './helpers/appWindow';

/**
 * 测试计划合套 C：左栏插件入口排序（Alt+↑/↓、右键菜单、拖动、拖过分隔线不生效）和设置页自动备份频率，
 * 同一个隔离数据目录里改完、关掉应用再开，顺序和档位都还在。
 */

const pluginList = (page: Page) => page.getByRole('list', { name: '插件入口' });
const essentialList = (page: Page) => page.getByRole('list', { name: '必备入口' });

/** 左栏插件组现在的顺序（按入口编号）。 */
async function pluginOrder(page: Page): Promise<string[]> {
  return pluginList(page)
    .locator('> li')
    .evaluateAll((items) => items.map((item) => item.getAttribute('data-entry-id') ?? ''));
}

async function essentialOrder(page: Page): Promise<string[]> {
  return essentialList(page)
    .locator('li')
    .evaluateAll((items) => items.map((item) => (item.textContent ?? '').trim()));
}

const announce = (page: Page) => page.locator('.side-foot-announce');

async function openBackup(page: Page) {
  await page.keyboard.press('Control+Comma');
  await expect(page.getByRole('dialog', { name: '设置' })).toBeVisible();
  await page.getByPlaceholder('搜索设置').fill('自动备份');
  const row = page.locator('[data-settings-key="backup.schedule"]');
  await expect(row).toBeVisible();
  return row;
}

/** 档位控件可能是下拉也可能是一排单选：按看得见的那种选。 */
async function chooseSchedule(row: ReturnType<Page['locator']>, label: string): Promise<void> {
  const select = row.locator('select');
  if ((await select.count()) > 0) {
    await select.selectOption({ label });
    return;
  }
  await row.getByRole('radio', { name: label }).click();
}

async function scheduleShown(row: ReturnType<Page['locator']>): Promise<string> {
  const select = row.locator('select');
  if ((await select.count()) > 0) {
    return select.evaluate((element) => {
      const picked = (element as HTMLSelectElement).selectedOptions[0];
      return picked?.textContent?.trim() ?? '';
    });
  }
  return (
    (await row.locator('[role="radio"][aria-checked="true"]').first().textContent()) ?? ''
  ).trim();
}

async function closeSettings(page: Page): Promise<void> {
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog', { name: '设置' })).toBeHidden();
}

test('左栏插件入口三种方式调顺序、拖过分隔线不生效、备份档位改了落库，重开应用都还在', async () => {
  test.setTimeout(300_000);
  // 自己建的数据目录：两次起应用用同一个，看重开以后还在不在；收尾时删掉。
  const dataDir = mkdtempSync(join(tmpdir(), 'pa-e2e-prefs-'));
  try {
    let { electronApp, page } = await launchApp({
      useTempDataDir: false,
      env: { FENG_DATA_DIR: dataDir },
    });
    let finalOrder: string[] = [];
    try {
      await expect(page.locator('.statusbar[data-connection="已连接"]')).toBeVisible();
      await setWindowWidth(electronApp, 1520);
      await prepareShot({ electronApp, page, theme: 'light', width: 1440 });
      await expect(pluginList(page).locator('> li')).not.toHaveCount(0);
      const start = await pluginOrder(page);
      expect(start.length).toBeGreaterThanOrEqual(3);
      const essentials = await essentialOrder(page);
      const items = pluginList(page).locator('> li');

      // 1. Alt+↑ 把第 2 项挪到第 1 位，读屏说新位置；再 Alt+↓ 挪回去。
      await items.nth(1).getByRole('button').first().focus();
      await page.keyboard.press('Alt+ArrowUp');
      await expect.poll(() => pluginOrder(page)).toEqual([start[1], start[0], ...start.slice(2)]);
      await expect(announce(page)).toContainText(
        `移到第 1 位，插件组共 ${String(start.length)} 个`,
      );
      // 已经在最上面再按 Alt+↑：顺序不动，读屏说到顶了。
      await page.keyboard.press('Alt+ArrowUp');
      await expect(announce(page)).toContainText('已经在插件组最上面');
      await page.keyboard.press('Alt+ArrowDown');
      await expect.poll(() => pluginOrder(page)).toEqual(start);

      // 2. 第 1 项右键「移到插件组最下面」，再在最后一项上右键「移到插件组最上面」。
      await items.nth(0).click({ button: 'right' });
      await page.getByRole('menuitem', { name: /移到插件组最下面/ }).click();
      await expect.poll(() => pluginOrder(page)).toEqual([...start.slice(1), start[0]]);
      await items.last().click({ button: 'right' });
      await page.getByRole('menuitem', { name: /移到插件组最上面/ }).click();
      await expect.poll(() => pluginOrder(page)).toEqual(start);

      // 3. 鼠标按住第 1 项拖过第 2 项中线松手：两项换位。
      const first = await items.nth(0).boundingBox();
      const second = await items.nth(1).boundingBox();
      if (first === null || second === null) throw new Error('量不到入口位置');
      await page.mouse.move(first.x + 40, first.y + first.height / 2);
      await page.mouse.down();
      await page.mouse.move(first.x + 40, first.y + first.height / 2 + 6, { steps: 4 });
      await page.mouse.move(first.x + 40, second.y + second.height * 0.8, { steps: 8 });
      await page.mouse.up();
      const swapped = [start[1] ?? '', start[0] ?? '', ...start.slice(2)];
      await expect.poll(() => pluginOrder(page)).toEqual(swapped);
      // 再按住一项拖到分隔线下面的必备组里松手：不越界，插件组和必备组的顺序都不变。
      const from = await items.nth(0).boundingBox();
      const target = await essentialList(page).locator('li').nth(1).boundingBox();
      if (from === null || target === null) throw new Error('量不到入口位置');
      await page.mouse.move(from.x + 40, from.y + from.height / 2);
      await page.mouse.down();
      await page.mouse.move(from.x + 40, from.y + from.height / 2 + 6, { steps: 4 });
      await page.mouse.move(target.x + 40, target.y + target.height / 2, { steps: 12 });
      await expect(page.locator('.side-foot-drop-line')).toHaveCount(0);
      await page.mouse.up();
      await expect.poll(() => pluginOrder(page)).toEqual(swapped);
      expect(await essentialOrder(page)).toEqual(essentials);
      finalOrder = swapped;

      // 备份档位：默认每周，切每小时再切每天；「只看我改过的」能列出它；关了设置重开还是每天。
      let row = await openBackup(page);
      expect(await scheduleShown(row)).toBe('每周');
      await chooseSchedule(row, '每小时');
      await expect.poll(() => scheduleShown(row)).toBe('每小时');
      await chooseSchedule(row, '每天');
      await expect.poll(() => scheduleShown(row)).toBe('每天');
      await expect(page.getByRole('alert')).toHaveCount(0);
      await expect
        .poll(() =>
          page.evaluate(async () => (await window.fengApp.getSettings()).values['backup.schedule']),
        )
        .toBe('daily');
      await page.getByPlaceholder('搜索设置').fill('');
      await page.getByRole('button', { name: /只看我改过的/ }).click();
      await expect(page.locator('[data-settings-key="backup.schedule"]')).toBeVisible();
      await page.getByRole('button', { name: /只看我改过的/ }).click();
      await closeSettings(page);
      row = await openBackup(page);
      expect(await scheduleShown(row)).toBe('每天');
      await closeSettings(page);
    } finally {
      await electronApp.close();
    }

    // 4. 关掉应用再开：插件组顺序和备份档位都还是最后调的那样，数据目录里有备份文件。
    ({ electronApp, page } = await launchApp({
      useTempDataDir: false,
      env: { FENG_DATA_DIR: dataDir },
    }));
    try {
      await expect(page.locator('.statusbar[data-connection="已连接"]')).toBeVisible();
      await expect.poll(() => pluginOrder(page)).toEqual(finalOrder);
      const row = await openBackup(page);
      expect(await scheduleShown(row)).toBe('每天');
      await closeSettings(page);
      const backupDir = join(dataDir, '备份');
      await expect
        .poll(() => (existsSync(backupDir) ? readdirSync(backupDir).length : 0), {
          timeout: 30_000,
        })
        .toBeGreaterThan(0);
    } finally {
      await electronApp.close();
    }
  } finally {
    // 测试自建的临时目录收尾时删掉。
    rmSync(dataDir, { recursive: true, force: true });
  }
});
