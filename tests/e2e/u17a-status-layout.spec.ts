// 覆盖：plugins/dispatch
import { expect, test } from '@playwright/test';
import { launchApp } from './helpers/appWindow';
import { turnOnReadOnly } from './helpers/readOnly';

test('U17a 状态栏右端操作组：顺序、尺寸、状态字与窄屏收起', async () => {
  const { electronApp, page } = await launchApp();
  try {
    await expect(page.locator('.statusbar[data-connection="已连接"]')).toBeVisible();
    await page.setViewportSize({ width: 1280, height: 800 });

    const layout = await page.evaluate(() => {
      const statusbar = document.querySelector('.statusbar')!;
      const actions = document.querySelector('.statusbar-actions')!;
      const buttons = [...actions.querySelectorAll<HTMLElement>('.dispatch-pause-btn')];
      const usage = actions.querySelector<HTMLElement>('[data-kind="usage-trigger"]');
      const pause = buttons[0] ?? null;
      const css = getComputedStyle(actions);
      const statusbox = statusbar.getBoundingClientRect();
      const actionsbox = actions.getBoundingClientRect();
      return {
        labels: buttons.map((button) => button.getAttribute('aria-label')),
        usageCount: document.querySelectorAll('[data-kind="usage-trigger"]').length,
        usageInStatusbar: usage?.closest('.statusbar') !== null,
        usageBeforePause:
          usage !== null && pause !== null
            ? Boolean(usage.compareDocumentPosition(pause) & Node.DOCUMENT_POSITION_FOLLOWING)
            : false,
        gap: css.columnGap,
        rightGap: statusbox.right - actionsbox.right,
        heights: buttons.map((button) => button.getBoundingClientRect().height),
        paddings: buttons.map((button) => getComputedStyle(button).paddingLeft),
        radii: buttons.map((button) => getComputedStyle(button).borderRadius),
        titles: buttons.map((button) => button.getAttribute('title')),
      };
    });
    // 走查 79：「禁止改文件」平时只在命令面板，状态栏开着时才出现。
    expect(layout.labels).toEqual(['全部暂停']);
    expect(layout.usageCount).toBe(1);
    expect(layout.usageInStatusbar).toBe(true);
    expect(layout.usageBeforePause).toBe(true);
    expect(layout.gap).toBe('8px');
    expect(layout.rightGap).toBeGreaterThanOrEqual(20);
    expect(layout.rightGap).toBeLessThanOrEqual(28);
    expect(layout.heights).toEqual([22]);
    expect(layout.paddings).toEqual(['8px']);
    expect(layout.radii).toEqual(['8px']);
    expect(layout.titles).toEqual(['停下所有在干活的成员，排队的不动']);
    expect(layout.titles.join(' ')).not.toContain('Ctrl+K');

    await page.locator('[data-kind="usage-trigger"]').click();
    await expect(page.locator('[data-kind="usage-popover"]')).toBeVisible();
    const popover = await page.evaluate(() => {
      const trigger = document
        .querySelector('[data-kind="usage-trigger"]')!
        .getBoundingClientRect();
      const panel = document.querySelector('[data-kind="usage-popover"]')!.getBoundingClientRect();
      return {
        width: panel.width,
        above: panel.bottom <= trigger.top,
        rightAligned: Math.abs(panel.right - trigger.right) <= 2,
      };
    });
    expect(popover.width).toBe(320);
    expect(popover.above).toBe(true);
    expect(popover.rightAligned).toBe(true);
    await page.locator('[data-kind="usage-trigger"]').click();

    await turnOnReadOnly(page);
    await expect(page.getByRole('button', { name: '允许改文件', exact: true })).toBeVisible();
    const onHeights = await page.evaluate(() =>
      [...document.querySelectorAll<HTMLElement>('.statusbar-actions .dispatch-pause-btn')].map(
        (button) => button.getBoundingClientRect().height,
      ),
    );
    expect(onHeights).toEqual([22, 22]);
    await page.getByRole('button', { name: '全部暂停', exact: true }).click();
    await expect(page.locator('.dispatch-state')).toHaveCount(2);
    expect(
      await page.evaluate(() => document.querySelectorAll('button .dispatch-state').length),
    ).toBe(0);
    const colors = await page.evaluate(() => ({
      resume: getComputedStyle(document.querySelector('.dispatch-pause-btn.is-resume')!)
        .backgroundColor,
      exit: getComputedStyle(document.querySelector('.dispatch-readonly-btn.is-exit')!)
        .backgroundColor,
    }));
    expect(colors.resume).toBe(colors.exit);

    // 任务中心也有一条「全部继续」，这里只看状态栏那一个。
    const pauseFocus = page
      .locator('.statusbar')
      .getByRole('button', { name: '全部继续', exact: true });
    await page.getByRole('button', { name: '允许改文件', exact: true }).focus();
    await page.keyboard.press('Tab');
    await expect(pauseFocus).toBeFocused();
    expect(await pauseFocus.evaluate((element) => getComputedStyle(element).outlineStyle)).not.toBe(
      'none',
    );

    await page.evaluate(() => window.fengApp.patchSettings({ 'reading.fontSize': 150 }));
    await expect(page.locator('.statusbar.is-compact')).toBeVisible();
    await expect(page.getByTestId('statusbar-more')).toBeVisible();
    await expect(page.locator('.statusbar.is-compact > .dispatch-state')).toHaveCount(2);
    expect(await page.locator('.statusbar > .dispatch-pause-btn:visible').count()).toBe(0);
    await page.getByTestId('statusbar-more').click();
    await expect(
      page.locator('.statusbar-more').getByRole('button', { name: '全部继续', exact: true }),
    ).toBeVisible();
    await expect(
      page.locator('.statusbar-more').getByRole('button', { name: '允许改文件' }),
    ).toBeVisible();
    await expect(
      page.locator('.statusbar-more').getByRole('button', { name: '用量', exact: true }),
    ).toBeVisible();
    const scaled = await page.evaluate(() => {
      const button = document.querySelector('.statusbar-more .dispatch-pause-btn.is-resume')!;
      const rect = button.getBoundingClientRect();
      const range = document.createRange();
      range.selectNodeContents(button);
      const text = range.getBoundingClientRect();
      return {
        height: rect.height,
        textInside: text.top >= rect.top && text.bottom <= rect.bottom,
        lineHeight: Number.parseFloat(getComputedStyle(button).lineHeight),
      };
    });
    expect(scaled.height).toBeGreaterThan(22);
    expect(scaled.lineHeight).toBeGreaterThan(20);
    expect(scaled.textInside).toBe(true);
  } finally {
    await electronApp.close();
  }
});
