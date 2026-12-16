// 覆盖：apps/ui/src/components/inbox
import { expect, test, type Page } from '@playwright/test';
import { launchApp } from './helpers/appWindow';

async function openPalette(page: Page): Promise<void> {
  await page.keyboard.press('Control+KeyK');
  await expect(page.getByTestId('command-palette')).toBeVisible();
}

/** 记下当前焦点落在谁身上：关面板后要回到同一个元素。 */
async function focusedOf(page: Page): Promise<string> {
  return page.evaluate(() => {
    const element = document.activeElement as HTMLElement | null;
    if (element === null) return '';
    return (
      element.getAttribute('aria-label') ??
      element.getAttribute('data-testid') ??
      element.getAttribute('placeholder') ??
      element.className
    );
  });
}

test('S29 命令面板：只用键盘走通一条命令', async () => {
  const { electronApp, page } = await launchApp();
  try {
    await expect(page.locator('.statusbar[data-connection="已连接"]')).toBeVisible();
    await page.setViewportSize({ width: 1280, height: 800 });

    await openPalette(page);
    // 打开时焦点就在输入框，不用再点。
    await expect(page.getByRole('combobox', { name: '搜你想做的事' })).toBeFocused();

    // 已有的动作都在，名字与菜单同名，键位写在右边：画成一颗一颗按键帽，读屏念「Ctrl 加 N」。
    const newChat = page.getByRole('option', { name: /^新对话/ });
    await expect(newChat.locator('.keycap')).toHaveText(['Ctrl', 'N']);
    await expect(newChat.getByRole('img', { name: 'Ctrl 加 N' })).toBeVisible();
    const settings = page.getByRole('option', { name: /打开设置/ });
    await expect(settings.locator('.keycap')).toHaveText(['Ctrl', ',']);
    await expect(settings.getByRole('img', { name: 'Ctrl 加 ,' })).toBeVisible();
    await expect(page.getByRole('option', { name: /打开任务中心/ })).toBeVisible();
    await expect(page.getByRole('option', { name: /通知/ })).toBeVisible();

    await page.keyboard.type('打开设置');
    await expect(page.getByRole('option')).toHaveCount(1);
    await page.keyboard.press('Enter');

    await expect(page.getByTestId('command-palette')).toBeHidden();
    await expect(page.getByRole('dialog', { name: '设置' })).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog', { name: '设置' })).toBeHidden();
  } finally {
    await electronApp.close();
  }
});

test('S29 命令面板：结果条数变化时输入框顶边不动', async () => {
  const { electronApp, page } = await launchApp();
  try {
    await expect(page.locator('.statusbar[data-connection="已连接"]')).toBeVisible();
    await page.setViewportSize({ width: 1280, height: 800 });

    await openPalette(page);
    const input = page.getByRole('combobox', { name: '搜你想做的事' });
    const inputTop = (): Promise<number> =>
      input.evaluate((element) => element.getBoundingClientRect().top);
    // 等入场动效落定再量（连着两次量到同一个值才算停）：机器忙时 200ms 的缩放会拖长，固定等 250ms 不够。
    let previous = Number.NaN;
    await expect
      .poll(async () => {
        const now = await inputTop();
        const settled = Math.abs(now - previous) < 0.5;
        previous = now;
        return settled;
      })
      .toBe(true);
    const initial = await inputTop();
    // 800 高窗口的五分之一是 160px，输入框就在它下面一点。
    expect(initial).toBeGreaterThan(160);
    expect(initial).toBeLessThan(210);

    await page.keyboard.type('设置');
    await expect(page.getByRole('option')).toHaveCount(2);
    expect(await inputTop()).toBeCloseTo(initial, 0);

    await page.keyboard.press('Control+KeyA');
    await page.keyboard.type('清理缓存');
    await expect(page.getByRole('option')).toHaveCount(0);
    expect(await inputTop()).toBeCloseTo(initial, 0);
  } finally {
    await electronApp.close();
  }
});

test('S29 命令面板：上下键选、没有匹配给中文说明、Esc 把焦点还回原处', async () => {
  const { electronApp, page } = await launchApp();
  try {
    await expect(page.locator('.statusbar[data-connection="已连接"]')).toBeVisible();
    await page.setViewportSize({ width: 1280, height: 800 });

    // 先用键盘落到一个已知控件上，关面板后要回到它。
    await page.keyboard.press('Tab');
    const before = await focusedOf(page);
    expect(before).not.toBe('');

    await openPalette(page);
    await page.keyboard.type('设置');
    await expect(page.getByRole('option')).toHaveCount(2);
    await expect(page.getByRole('option').first()).toHaveAttribute('aria-selected', 'true');
    await page.keyboard.press('ArrowDown');
    await expect(page.getByRole('option').nth(1)).toHaveAttribute('aria-selected', 'true');
    await page.keyboard.press('ArrowUp');
    await expect(page.getByRole('option').first()).toHaveAttribute('aria-selected', 'true');

    // 没有匹配：给一句中文说明，举几个能搜到的词。
    await page.keyboard.press('Control+KeyA');
    await page.keyboard.type('清理缓存');
    await expect(page.getByRole('option')).toHaveCount(0);
    await expect(page.getByText(/没找到和「清理缓存」有关的操作/)).toBeVisible();
    await expect(page.getByText(/换一个词试试：新对话、设置、任务中心、通知/)).toBeVisible();

    await page.keyboard.press('Escape');
    await expect(page.getByTestId('command-palette')).toBeHidden();
    // Radix 在关闭后下一拍才把焦点还回去，等一下再断言。
    await expect.poll(async () => focusedOf(page), { timeout: 3000 }).toBe(before);
  } finally {
    await electronApp.close();
  }
});

test('S29 命令面板：无障碍标注与文字对比度扫描', async () => {
  const { electronApp, page } = await launchApp();
  try {
    await expect(page.locator('.statusbar[data-connection="已连接"]')).toBeVisible();
    await page.keyboard.press('Control+KeyK');
    await expect(page.getByTestId('command-palette')).toBeVisible();

    const scan = await page.evaluate(() => {
      const channels = (value: string): number[] => {
        const trimmed = value.trim();
        if (trimmed.startsWith('#')) {
          const hex = trimmed.slice(1);
          const full = hex.length === 3 ? hex.replace(/./g, (part) => part + part) : hex;
          return [0, 2, 4].map((at) => Number.parseInt(full.slice(at, at + 2), 16));
        }
        const found =
          trimmed
            .match(/[\d.]+/g)
            ?.slice(0, 3)
            .map(Number) ?? [];
        return found.length === 3 ? found : [0, 0, 0];
      };
      const luminance = (rgb: number[]): number => {
        const [red, green, blue] = rgb.map((channel) => {
          const value = channel / 255;
          return value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
        });
        return 0.2126 * red! + 0.7152 * green! + 0.0722 * blue!;
      };
      const contrast = (foreground: number[], background: number[]): number => {
        const first = luminance(foreground);
        const second = luminance(background);
        return (Math.max(first, second) + 0.05) / (Math.min(first, second) + 0.05);
      };
      const root = getComputedStyle(document.documentElement);
      const surface = channels(root.getPropertyValue('--c-surface-raised'));
      const colorOf = (selector: string): number[] =>
        channels(getComputedStyle(document.querySelector(selector)!).color);
      const dialog = document.querySelector('[data-testid="command-palette"]')!;
      const input = document.querySelector('.command-palette-input')!;
      return {
        modal: dialog.getAttribute('aria-modal'),
        label: dialog.querySelector('.sr-only')?.textContent ?? '',
        controls: input.getAttribute('aria-controls'),
        active: input.getAttribute('aria-activedescendant') ?? '',
        outline: getComputedStyle(input).outlineWidth,
        inputText: contrast(colorOf('.command-palette-input'), surface),
        itemText: contrast(colorOf('.command-palette-label'), surface),
        shortcutText: contrast(colorOf('.command-palette-shortcut'), surface),
      };
    });

    expect(scan.modal).toBe('true');
    expect(scan.label).toBe('命令面板');
    expect(scan.controls).not.toBe('');
    expect(scan.active).not.toBe('');
    // 焦点环用全局令牌；设备缩放下实测宽度会是 2px 的小数近似，只验它确实在。
    expect(Number.parseFloat(scan.outline)).toBeGreaterThan(0);
    expect(scan.inputText).toBeGreaterThanOrEqual(4.5);
    expect(scan.itemText).toBeGreaterThanOrEqual(4.5);
    expect(scan.shortcutText).toBeGreaterThanOrEqual(4.5);
  } finally {
    await electronApp.close();
  }
});

test('S29 命令面板：鼠标点也能执行，通知从面板打开', async () => {
  const { electronApp, page } = await launchApp();
  try {
    await expect(page.locator('.statusbar[data-connection="已连接"]')).toBeVisible();
    await page.setViewportSize({ width: 1280, height: 800 });

    await openPalette(page);
    await page.getByRole('option', { name: /通知/ }).click();
    await expect(page.getByTestId('command-palette')).toBeHidden();
    await expect(page.locator('[data-kind="inbox-popover"]')).toBeVisible();

    await page.keyboard.press('Escape');
    await expect(page.locator('[data-kind="inbox-popover"]')).toBeHidden();

    // 任务中心是一张整页：命令面板「打开任务中心」打开它，页头最右的关闭收起。
    await openPalette(page);
    await page.getByRole('option', { name: /打开任务中心/ }).click();
    await expect(page.getByTestId('command-palette')).toBeHidden();
    await expect(page.getByRole('region', { name: '任务中心' })).toBeVisible();
    await page.getByTestId('plugin-page-back').click();
    await expect(page.getByRole('region', { name: '任务中心' })).toHaveCount(0);
  } finally {
    await electronApp.close();
  }
});
