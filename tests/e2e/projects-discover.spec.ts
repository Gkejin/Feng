// 覆盖：plugins/projects
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, type ElectronApplication } from '@playwright/test';
import { launchApp } from './helpers/appWindow';

/**
 * 项目页「在这台电脑上找项目」：打开就在常放代码的几处找，找完有一句交代；
 * 「另选文件夹找」从指定的文件夹往下找，勾上一个、改成私人，「登记勾选的 1 个」后弹窗关掉、清单里多出这一项。
 */

/** 选文件夹换成固定答案：测试不弹系统窗口。 */
async function stubPickFolder(electronApp: ElectronApplication, folder: string): Promise<void> {
  await electronApp.evaluate(({ dialog }, target) => {
    dialog.showOpenDialog = () => Promise.resolve({ canceled: false, filePaths: [target] });
  }, folder);
}

test('在这台电脑上找项目：另选文件夹找到版本库，勾选后一次登记', async () => {
  // 默认那几处（家目录等）在真机上可能很多，找一次最多等 2 分钟。
  test.setTimeout(360_000);
  const dir = mkdtempSync(join(tmpdir(), 'feng-projects-discover-'));
  const repo = join(dir, 'discover-demo');
  mkdirSync(repo);
  execFileSync('git', ['init', '--quiet'], { cwd: repo });
  const { electronApp, page } = await launchApp();
  try {
    await expect(page.locator('.statusbar[data-connection="已连接"]')).toBeVisible();
    await stubPickFolder(electronApp, dir);
    await page.getByRole('button', { name: '项目', exact: true }).click();
    await page.getByRole('button', { name: '在这台电脑上找项目' }).first().click();

    const dialog = page.getByRole('dialog', { name: '在这台电脑上找项目' });
    await expect(dialog).toBeVisible();
    // 先找默认那几处：找完一定有一句「看了几个文件夹，找到几个项目」。
    // 先等它出结果或出错，再对整块的字下结论：没找成时报出来的是弹窗里写的原因，不只是「没找到这一句」。
    const body = dialog.locator('.pj-discover');
    await expect(body.locator('.pj-discover-summary, .pj-state.is-error')).toBeVisible({
      timeout: 150_000,
    });
    expect(await body.innerText()).toContain('看了');
    await expect(body.locator('.pj-discover-summary')).toContainText('看了');

    await dialog.getByRole('button', { name: '另选文件夹找' }).click();
    const row = dialog.locator('.pj-discover-row', { hasText: 'discover-demo' });
    await expect(row).toBeVisible({ timeout: 60_000 });
    // 一个都不默认勾：登记按钮先灰着。
    await expect(dialog.getByRole('button', { name: '先勾要登记的项目' })).toBeDisabled();
    await row.getByRole('checkbox', { name: 'discover-demo' }).check();
    await dialog.getByRole('button', { name: '登记勾选的 1 个' }).click();

    await expect(dialog).toHaveCount(0);
    await expect(page.getByText('已登记「discover-demo」')).toBeVisible();
    await expect(page.locator('.pj-card-name', { hasText: 'discover-demo' })).toBeVisible();
  } finally {
    await electronApp.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
