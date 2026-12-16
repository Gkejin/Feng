// 覆盖：plugins/dispatch
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import { launchApp, prepareShot, setWindowWidth, type Theme } from './helpers/appWindow';

const SAMPLE = JSON.stringify({
  说明: 'S34f2 闪烁测试配置',
  派活名额: {
    成员: [{ 名称: '风', 上限: 2, 锁前缀: '派命令行子代理-风-' }],
  },
});

/**
 * 高亮底板左边那 3px 竖条用 --c-border（默认护眼主题浅色 #857e6d、深色 #867d70）：
 * 蓝色 --c-info 只留给焦点框（界面设计约束，C1），定位高亮不再用蓝。
 */
const BAR_RGB: Record<Theme, readonly [number, number, number]> = {
  light: [133, 126, 109],
  dark: [134, 125, 112],
};

async function runFlashCase(theme: Theme, label: string, width: number): Promise<void> {
  const root = mkdtempSync(join(tmpdir(), 's34f2-flash-'));
  const file = join(root, '派活配置.json');
  writeFileSync(file, SAMPLE, 'utf8');
  const launched = await launchApp({ env: { FENG_DISPATCH_CONFIG: file } });
  try {
    const { page, electronApp } = launched;
    await expect(page.locator('.statusbar[data-connection="已连接"]')).toBeVisible({
      timeout: 30_000,
    });
    await page.keyboard.press('Control+Comma');
    await expect(page.getByRole('dialog', { name: '设置' })).toBeVisible();
    const row = page.locator('[data-settings-key="dispatch.feng.limit"]');
    await expect(row).toBeVisible();

    await setWindowWidth(electronApp, width);
    await prepareShot({ electronApp, page, theme, width });
    await page.setViewportSize({ width, height: 920 });

    // 截图需要类先留着；把 2 秒撤高亮的回调暂存，拍完再执行。
    await page.evaluate(() => {
      const original = window.setTimeout.bind(window);
      const held: (() => void)[] = [];
      (window as unknown as Record<string, unknown>)['__s34f2OriginalSetTimeout'] = original;
      (window as unknown as Record<string, unknown>)['__s34f2HeldFlashTimers'] = held;
      window.setTimeout = ((handler: TimerHandler, timeout?: number, ...args: unknown[]) => {
        if (timeout === 1500 && typeof handler === 'function') {
          held.push(() => (handler as (...values: unknown[]) => void)(...args));
          return 0;
        }
        return original(handler, timeout, ...args);
      }) as typeof window.setTimeout;
    });

    await page.evaluate(() => {
      window.dispatchEvent(
        new CustomEvent('feng-open-setting', {
          detail: { targetId: 'dispatch.feng.limit' },
        }),
      );
    });
    await expect(row).toHaveClass(/is-flash/);

    const shot = await page.locator('.settings-page').screenshot({
      path: test.info().outputPath(`并发上限设置定位高亮-${label}-${width}.png`),
    });
    const pixels = await page.evaluate(
      async ({ base64, key }) => {
        const image = new Image();
        image.src = 'data:image/png;base64,' + base64;
        await image.decode();
        const canvas = document.createElement('canvas');
        canvas.width = image.width;
        canvas.height = image.height;
        const context = canvas.getContext('2d');
        if (context === null) throw new Error('画布不可用');
        context.drawImage(image, 0, 0);
        const target = document.querySelector('[data-settings-key="' + key + '"]');
        const settings = document.querySelector('.settings-page');
        if (target === null || settings === null) throw new Error('找不到目标行');
        const pageRect = settings.getBoundingClientRect();
        const rect = target.getBoundingClientRect();
        const at = (x: number, y: number): readonly [number, number, number] => {
          const data = context.getImageData(Math.round(x), Math.round(y), 1, 1).data;
          return [data[0] ?? 0, data[1] ?? 0, data[2] ?? 0];
        };
        // 底板画在行外（::after 左右各让出 12），竖条在底板最左那 3px
        const extend = parseFloat(getComputedStyle(target, '::after').left) || 0;
        const localX = rect.left - pageRect.left;
        const localY = rect.top - pageRect.top;
        return {
          center: at(localX + rect.width * 0.55, localY + rect.height * 0.5),
          bar: at(localX + extend + 1, localY + rect.height * 0.5),
          canvas: at(4, 4),
        };
      },
      { base64: shot.toString('base64'), key: 'dispatch.feng.limit' },
    );
    expect(pixels.center, '截图里目标行中间不能是页面底色').not.toEqual(pixels.canvas);
    expect(pixels.bar, '截图里目标行左侧竖条要是 --c-border').toEqual(BAR_RGB[theme]);
    await expect(page.locator('#dispatch-limit-feng')).toBeFocused();
    const titleTop = await page
      .locator('[data-group="成员"] > .settings-group-title')
      .evaluate((node) => node.getBoundingClientRect().top);
    const stickyBottom = await page
      .locator('.settings-sticky')
      .evaluate((node) => node.getBoundingClientRect().bottom);
    expect(titleTop, '成员组标题不能被吸顶搜索栏压住').toBeGreaterThanOrEqual(stickyBottom - 1);
    await page.evaluate(() => {
      const bridge = window as unknown as Record<string, unknown>;
      const held = bridge['__s34f2HeldFlashTimers'] as (() => void)[];
      window.setTimeout = bridge['__s34f2OriginalSetTimeout'] as typeof window.setTimeout;
      for (const run of held) run();
    });
    await expect(row).not.toHaveClass(/is-flash/, { timeout: 5_000 });
  } finally {
    await launched.electronApp.close();
    rmSync(root, { recursive: true, force: true });
  }
}

for (const theme of ['light', 'dark'] as const) {
  for (const width of [1280, 1024]) {
    const label = theme === 'light' ? '浅色' : '深色';
    test(`S34f2：${label} ${width} 并发上限深链高亮、聚焦并避开吸顶栏`, async () => {
      test.setTimeout(120_000);
      await runFlashCase(theme, label, width);
    });
  }
}
