// 覆盖：plugins/canvas
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, type ElectronApplication, type Page } from '@playwright/test';
import {
  launchApp,
  setTheme,
  setWindowWidth,
  waitForFonts,
  clearHover,
  shotOutputDir,
} from './helpers/appWindow';
const WIDTH = 1440;
const HEIGHT = 900;

/** 窗口和 CSS 视口都定到 1440×900，截图前等字体、清悬停。 */
async function prepare1440x900(electronApp: ElectronApplication, page: Page): Promise<void> {
  await setWindowWidth(electronApp, WIDTH);
  await electronApp.evaluate(
    ({ BrowserWindow }, size) => {
      BrowserWindow.getAllWindows()[0]?.setContentSize(size.width, size.height);
    },
    { width: WIDTH, height: HEIGHT },
  );
  await setTheme(page, 'light');
  await page.setViewportSize({ width: WIDTH, height: HEIGHT });
  await expect
    .poll(() => page.evaluate(() => ({ w: window.innerWidth, h: window.innerHeight })))
    .toEqual({ w: WIDTH, h: HEIGHT });
  await waitForFonts(page);
  await clearHover(page);
}

/** 1440×900 是硬要求：直接从 PNG 的 IHDR 上读宽高，不靠肉眼。 */
async function shot(page: Page, path: string): Promise<void> {
  const png = await page.screenshot({ path, animations: 'disabled' });
  expect(png.readUInt32BE(16), '截图宽度').toBe(WIDTH);
  expect(png.readUInt32BE(20), '截图高度').toBe(HEIGHT);
}

test('画布验收截图：空画布说明与裁剪弹窗', async () => {
  test.setTimeout(300_000);
  // 截图一律进这条用例自己的输出目录（跑时加 --output 就落到那里）。
  const shotDir = shotOutputDir();
  const fixture = mkdtempSync(join(tmpdir(), 'feng-canvas-shot-'));
  let electronApp: ElectronApplication | undefined;
  try {
    const launched = await launchApp();
    electronApp = launched.electronApp;
    const { page } = launched;
    await expect(page.locator('.statusbar[data-connection="已连接"]')).toBeVisible({
      timeout: 120_000,
    });
    await prepare1440x900(electronApp, page);

    // 左栏底部入口进画布整页，新建一张没有任何块的空画布。
    await page.getByTestId('open-page-canvas-main').click();
    await expect(page.locator('.cv-page')).toBeVisible();
    // 还没有画布时只有中间空状态里那一个「新建画布」。
    await expect(page.locator('.cv-list').getByRole('button', { name: '新建画布' })).toHaveCount(0);
    await page.locator('.cv-empty').getByRole('button', { name: '新建画布' }).click();
    await page.getByRole('textbox', { name: '新画布的名字' }).fill('验收空画布');
    await page.locator('.cv-new-form').getByRole('button', { name: '新建' }).click();
    await expect(page.locator('.cv-list-item').filter({ hasText: '验收空画布' })).toBeVisible();
    await expect(page.locator('.cv-empty-note')).toHaveText(
      '点左上角加文字、图片或视频，也可以把文件拖进来，或按 Ctrl+V 粘贴',
    );
    await shot(page, join(shotDir, '验收-空画布-1440.png'));

    // 系统选图窗口点不了：换成直接交回临时目录里的一张真 PNG，走的仍是界面「图片」按钮。
    const png = await electronApp.evaluate(({ nativeImage }) => {
      const w = 600;
      const h = 400;
      const pixels = Buffer.alloc(w * h * 4);
      for (let y = 0; y < h; y += 1) {
        for (let x = 0; x < w; x += 1) {
          const at = (y * w + x) * 4;
          pixels[at] = x < w / 2 ? 220 : 40;
          pixels[at + 1] = y < h / 2 ? 180 : 80;
          pixels[at + 2] = 120;
          pixels[at + 3] = 255;
        }
      }
      return nativeImage
        .createFromBitmap(pixels, { width: w, height: h })
        .toPNG()
        .toString('base64');
    });
    const picture = join(fixture, '验收图片.png');
    writeFileSync(picture, Buffer.from(png, 'base64'));
    await electronApp.evaluate(({ dialog }, file) => {
      dialog.showOpenDialog = () => Promise.resolve({ canceled: false, filePaths: [file] });
    }, picture);
    await page
      .getByRole('toolbar', { name: '添加到画布' })
      .getByRole('button', { name: '图片' })
      .click();
    await expect(page.locator('.cv-image')).toBeVisible();
    await expect(page.locator('.cv-image-note')).toHaveCount(0);
    await page.locator('.cv-image').click();
    await page.getByRole('toolbar', { name: '图片' }).getByRole('button', { name: '裁剪' }).click();
    await expect(page.getByRole('heading', { name: '裁剪图片' })).toBeVisible();
    await expect(page.locator('.cv-crop-tip')).toContainText('按方向键微调，按住 Shift 步子更大');
    await expect(page.locator('.cv-crop-corner')).toHaveCount(4);
    await shot(page, join(shotDir, '验收-裁剪-1440.png'));
  } finally {
    await electronApp?.close();
    rmSync(fixture, { recursive: true, force: true });
  }
});

test('空画布正中只留一句说明，不和工具条重复；点工具条「文字」新建的文字块直接能打字', async () => {
  test.setTimeout(180_000);
  let electronApp: ElectronApplication | undefined;
  try {
    const launched = await launchApp();
    electronApp = launched.electronApp;
    const { page } = launched;
    await expect(page.locator('.statusbar[data-connection="已连接"]')).toBeVisible({
      timeout: 120_000,
    });
    await setWindowWidth(electronApp, WIDTH);
    await page.getByTestId('open-page-canvas-main').click();
    await page.locator('.cv-empty').getByRole('button', { name: '新建画布' }).click();
    await page.getByRole('textbox', { name: '新画布的名字' }).fill('中间按钮');
    await page.locator('.cv-new-form').getByRole('button', { name: '新建' }).click();
    const card = page.locator('.cv-empty-card');
    await expect(card).toBeVisible();
    // 走查 #51：空状态中间不再放一排和工具条一样的「文字」「图片」。
    await expect(card.getByRole('button')).toHaveCount(0);
    // 照真人点：不加 force，被画布底层盖住时 Playwright 会报「别的元素截了点击」。
    await page
      .getByRole('toolbar', { name: '添加到画布' })
      .getByRole('button', { name: '文字' })
      .click({ timeout: 5_000 });
    await expect(page.locator('.cv-node')).toHaveCount(1);
    // 走查 #77：新建的文字块光标直接落进去，接着打字就进块里。
    const field = page.getByRole('textbox', { name: '文字内容' });
    await expect(field).toBeFocused();
    await page.keyboard.type('直接打字');
    await expect(field).toHaveValue('直接打字');
    await expect(card).toHaveCount(0);
  } finally {
    await electronApp?.close();
  }
});
