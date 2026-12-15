// 覆盖：apps/ui/src/components/status
import { expect, test, type Page } from '@playwright/test';
import { THEME_PACKAGES } from '../../packages/contracts/src/settings';
import { launchApp } from './helpers/appWindow';

async function openSettings(page: Page): Promise<void> {
  await page.keyboard.press('Control+Comma');
  await expect(page.getByRole('dialog', { name: '设置' })).toBeVisible();
  await expect(page.getByRole('radiogroup', { name: '主题包' })).toBeVisible();
}

async function appearance(page: Page) {
  return page.evaluate(() => {
    const style = getComputedStyle(document.documentElement);
    return {
      packageId: document.documentElement.dataset['themePackage'],
      mode: document.documentElement.dataset['theme'],
      canvas: style.getPropertyValue('--c-canvas').trim(),
      textBase: style.getPropertyValue('--text-base').trim(),
      radiusMd: style.getPropertyValue('--radius-md').trim(),
    };
  });
}

async function noHorizontalOverflow(page: Page): Promise<boolean> {
  return page.evaluate(() => {
    const settings = document.querySelector<HTMLElement>('.settings-page');
    const app = document.querySelector<HTMLElement>('.app');
    return (
      document.documentElement.scrollWidth <= document.documentElement.clientWidth &&
      (settings === null || settings.scrollWidth <= settings.clientWidth + 1) &&
      (app === null || app.scrollWidth <= app.clientWidth + 1)
    );
  });
}

test('三套主题可切换、显示介绍、持久化并在刷新后保持，且不横向溢出', async () => {
  const { electronApp, page } = await launchApp();
  try {
    await page.emulateMedia({ colorScheme: 'light' });
    await openSettings(page);
    await expect(page.locator('.settings-theme-card')).toHaveCount(3);
    await expect(page.locator('.settings-theme-description')).toHaveCount(3);
    for (const text of ['长时间专注', '阅读与写方案', '低光环境']) {
      await expect(
        page.locator('.settings-theme-description').filter({ hasText: text }),
      ).toBeVisible();
    }

    await page.getByTestId('settings-theme-package-paper').click();
    await expect(page.locator('html')).toHaveAttribute('data-theme-package', 'paper');
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
    await expect.poll(async () => (await appearance(page)).textBase).toBe('1rem');
    expect((await appearance(page)).radiusMd).toBe('12px');
    await expect
      .poll(async () => page.evaluate(() => window.fengApp.getSettings()))
      .toMatchObject({ values: { theme: 'system', 'theme.package': 'paper' } });

    await page.getByTestId('settings-theme-package-ink').click();
    await expect(page.locator('html')).toHaveAttribute('data-theme-package', 'ink');
    await expect
      .poll(async () => Number.parseFloat((await appearance(page)).textBase))
      // 三套主题包字号排位一致后，墨黑正文和护眼同为 15px（0.9375rem）；墨黑靠 6px 小圆角区分。
      .toBeCloseTo(0.9375);
    expect((await appearance(page)).radiusMd).toBe('6px');
    await expect
      .poll(async () => page.evaluate(() => window.fengApp.getSettings()))
      .toMatchObject({ values: { 'theme.package': 'ink' } });

    for (const width of [1024, 1280]) {
      await page.setViewportSize({ width, height: 800 });
      await expect.poll(() => noHorizontalOverflow(page)).toBe(true);
    }

    await page.reload();
    await expect(page.locator('.statusbar[data-connection="已连接"]')).toBeVisible();
    await expect(page.locator('html')).toHaveAttribute('data-theme-package', 'ink');
    await expect
      .poll(async () => page.evaluate(() => window.fengApp.getSettings()))
      .toMatchObject({ values: { 'theme.package': 'ink' } });
    await openSettings(page);
    await expect(page.getByTestId('settings-theme-package-ink').locator('input')).toBeChecked();
    await expect.poll(() => noHorizontalOverflow(page)).toBe(true);
  } finally {
    await electronApp.close();
  }
});

function accentOf(page: Page): Promise<string> {
  return page.evaluate(() =>
    getComputedStyle(document.documentElement).getPropertyValue('--c-accent').trim(),
  );
}

function savedAppearance(page: Page): Promise<Record<string, unknown>> {
  return page.evaluate(async () => {
    const { values } = await window.fengApp.getSettings();
    return {
      theme: values['theme'],
      'theme.package': values['theme.package'],
      'theme.overrides': values['theme.overrides'],
    };
  });
}

test('边看边改：改动马上用上、颜色只改这一套，取消回到打开前，完成就留下', async () => {
  const { electronApp, page } = await launchApp();
  try {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.emulateMedia({ colorScheme: 'light' });
    await openSettings(page);
    const before = await savedAppearance(page);
    const accentBefore = await accentOf(page);

    // 从设置页打开：设置页收起，面板贴在窗口一侧，焦点交给面板。
    await page.getByTestId('settings-open-design-panel').click();
    await expect(page.getByRole('dialog', { name: '设置' })).toBeHidden();
    const panel = page.getByRole('dialog', { name: '边看边改' });
    await expect(panel).toBeVisible();
    await expect(panel).toBeFocused();
    await expect(panel.getByRole('heading', { name: '暖灰 · 浅色的颜色' })).toBeVisible();

    await panel.getByLabel('强调色', { exact: true }).fill('#123456');
    await expect.poll(() => accentOf(page)).toBe('#123456');
    await expect.poll(async () => (await appearance(page)).canvas).toBe('#f4f2ec');

    // 浅色里改的强调色不带进深色；切回浅色还在。
    await panel.getByRole('radio', { name: '深色' }).click();
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
    await expect(panel.getByRole('heading', { name: '暖灰 · 深色的颜色' })).toBeVisible();
    await expect.poll(() => accentOf(page)).not.toBe('#123456');
    await panel.getByRole('radio', { name: '浅色' }).click();
    await expect.poll(() => accentOf(page)).toBe('#123456');

    // 色值格里粘六位色值就用上；正文和背景太接近时正文说后果和怎么调，对比度数值只放悬停提示。
    await panel.getByLabel('正文色色值').fill('#eeeeee');
    const contrastWarning = panel.getByRole('status').filter({ hasText: '正文和背景颜色太接近' });
    await expect(contrastWarning).toBeVisible();
    await expect(contrastWarning).toHaveAttribute('title', /^对比度 \d+\.\d:1，至少要 4\.5:1$/u);

    // 面板开着也能挪到另一边，不拦别的页面。
    await panel.getByRole('button', { name: '挪到左边' }).click();
    await expect(panel).toHaveAttribute('data-side', 'left');

    // 取消改动：设置写回打开前，回到设置页那一项，焦点在「边看边改」上。
    await panel.getByRole('button', { name: '取消改动' }).click();
    await expect(panel).toBeHidden();
    await expect.poll(() => savedAppearance(page)).toEqual(before);
    await expect.poll(() => accentOf(page)).toBe(accentBefore);
    await expect(page.getByRole('dialog', { name: '设置' })).toBeVisible();
    await expect(page.getByTestId('settings-open-design-panel')).toBeFocused();

    // 完成：改动留下；面板里按 Esc 也是完成。
    await page.getByTestId('settings-open-design-panel').click();
    await panel.getByLabel('强调色', { exact: true }).fill('#123456');
    await expect.poll(() => accentOf(page)).toBe('#123456');
    await panel.getByRole('button', { name: '完成' }).click();
    await expect(panel).toBeHidden();
    await expect.poll(() => accentOf(page)).toBe('#123456');
    await page.getByTestId('settings-open-design-panel').click();
    await panel.getByRole('radio', { name: '宽松' }).click();
    await page.keyboard.press('Escape');
    await expect(panel).toBeHidden();
    await expect
      .poll(async () => String((await savedAppearance(page))['theme.overrides']))
      .toContain('comfortable');

    // 设置页的「清除自定义调整」清掉全部改动。
    await page.getByRole('button', { name: '清除自定义调整' }).click();
    await expect.poll(() => accentOf(page)).toBe(accentBefore);
    await expect.poll(async () => (await savedAppearance(page))['theme.overrides']).toBe('');
  } finally {
    await electronApp.close();
  }
});

test('system 按每套自己的浅深版本解析，固定 light/dark 仍优先于系统', async () => {
  const { electronApp, page } = await launchApp();
  try {
    await openSettings(page);
    for (const packageId of THEME_PACKAGES) {
      await page.evaluate(
        (next) => window.fengApp.patchSettings({ theme: 'system', 'theme.package': next }),
        packageId,
      );
      await page.emulateMedia({ colorScheme: 'light' });
      await expect(page.locator('html')).toHaveAttribute('data-theme-package', packageId);
      await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
      const light = await appearance(page);
      for (const width of [1024, 1280]) {
        await page.setViewportSize({ width, height: 800 });
        await expect.poll(() => noHorizontalOverflow(page)).toBe(true);
      }

      await page.emulateMedia({ colorScheme: 'dark' });
      await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
      const dark = await appearance(page);
      expect(dark.packageId).toBe(packageId);
      expect(dark.canvas).not.toBe(light.canvas);
      expect(dark.textBase).toBe(light.textBase);
      expect(dark.radiusMd).toBe(light.radiusMd);
      for (const width of [1024, 1280]) {
        await page.setViewportSize({ width, height: 800 });
        await expect.poll(() => noHorizontalOverflow(page)).toBe(true);
      }
    }

    await page.evaluate(() =>
      window.fengApp.patchSettings({ theme: 'dark', 'theme.package': 'paper' }),
    );
    await page.emulateMedia({ colorScheme: 'light' });
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
    await page.evaluate(() =>
      window.fengApp.patchSettings({ theme: 'light', 'theme.package': 'paper' }),
    );
    await page.emulateMedia({ colorScheme: 'dark' });
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
  } finally {
    await electronApp.close();
  }
});
