// 覆盖：apps/ui/src/components/preview apps/ui/src/components/reading
import { copyFileSync, mkdtempSync, rmSync } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { launchApp, prepareShot, capturing, shotOutputDir } from './helpers/appWindow';
import { REAL_DISPATCH_CONFIG } from './helpers/realFiles.mjs';

const CONNECTED = '.statusbar[data-connection="已连接"]';

function tempDispatchConfig(): { root: string; config: string } {
  const root = mkdtempSync(join(tmpdir(), 's12-reading-'));
  const config = join(root, '派活配置.json');
  copyFileSync(REAL_DISPATCH_CONFIG, config);
  return { root, config };
}

async function open(page: Page): Promise<void> {
  await expect(page.locator(CONNECTED)).toBeVisible();
  await page.keyboard.press('Control+Comma');
  await expect(page.getByRole('dialog', { name: '设置' })).toBeVisible();
  await expect(page.locator('[data-settings-key="reading.fontSize"]')).toBeVisible();
}

async function patch(page: Page, values: Record<string, unknown>): Promise<void> {
  await page.evaluate((next) => window.fengApp.patchSettings(next), values);
}

async function groups(page: Page, payload: Record<string, unknown>): Promise<void> {
  await page.evaluate(async (body) => {
    await window.fengApp.groupsCommand(body);
  }, payload);
}

/** 等阅读令牌真正落到根元素，避免拍在应用之前。 */
async function waitReading(page: Page, property: string, value: string): Promise<void> {
  await expect
    .poll(() =>
      page.evaluate(
        (name) => getComputedStyle(document.documentElement).getPropertyValue(name).trim(),
        property,
      ),
    )
    .toBe(value);
}

test('S12：阅读四组值真生效，200% 不出横向滚动，文本不丢', async () => {
  const { root, config } = tempDispatchConfig();
  let electronApp: Awaited<ReturnType<typeof launchApp>>['electronApp'] | undefined;
  try {
    const launched = await launchApp({ env: { FENG_DISPATCH_CONFIG: config } });
    electronApp = launched.electronApp;
    await open(launched.page);
    const page = launched.page;
    const before = await page.locator('[data-settings-key="reading.fontSize"]').textContent();
    const initial = await page.evaluate(() => window.fengApp.getSettings());
    expect(initial.values['reading.lineFocus']).toBe('off');
    expect(
      await page.evaluate(() =>
        getComputedStyle(document.documentElement).getPropertyValue('--reading-focus').trim(),
      ),
    ).toBe('0');
    await patch(page, {
      'reading.fontSize': 150,
      'reading.lineHeight': 190,
      'reading.maxWidth': 640,
      'reading.lineFocus': '3',
    });
    await expect
      .poll(() =>
        page.evaluate(() =>
          getComputedStyle(document.documentElement).getPropertyValue('--reading-scale').trim(),
        ),
      )
      .toBe('1.5');
    await expect
      .poll(() =>
        page.evaluate(() =>
          getComputedStyle(document.documentElement).getPropertyValue('--reading-leading').trim(),
        ),
      )
      .toBe('1.9');
    const measure = await page.evaluate(() =>
      parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--reading-measure')),
    );
    expect(measure).toBeCloseTo(640 / 15, 3);
    expect(
      await page.evaluate(() =>
        getComputedStyle(document.documentElement).getPropertyValue('--reading-focus').trim(),
      ),
    ).toBe('3');
    // 字号做成「界面缩放」滑块，旁边写着带单位的值（走查 34、57）。
    expect(before).toContain('界面缩放');
    // 设置表单只在打开那一刻取值（坏值要留在框里报错），上面是从外面直接写的设置，关掉重开再看滑块。
    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog', { name: '设置' })).toHaveCount(0);
    await open(page);
    await expect(
      page.locator('[data-settings-key="reading.fontSize"] .settings-range-value'),
    ).toHaveText('150 %');
    await expect(
      page.locator('[data-settings-key="reading.lineHeight"] .settings-range-value'),
    ).toHaveText('1.9 倍');
    // 行宽 640 像素：对话正文是阅读宽度的 1.5 倍，约 64 字。
    await expect(
      page.locator('[data-settings-key="reading.maxWidth"] .settings-range-value'),
    ).toHaveText('对话每行约 64 字');
    await expect(page.getByTestId('settings-reading-preview')).toBeVisible();
    await expect(page.locator('.settings-reading-preview-line.is-dim')).toHaveCount(2);
    await patch(page, { 'reading.fontSize': 200 });
    await expect
      .poll(() =>
        page.evaluate(
          () => document.documentElement.scrollWidth <= document.documentElement.clientWidth,
        ),
      )
      .toBe(true);
  } finally {
    if (electronApp) await electronApp.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test('S12b：危险动作先拦下默认开，点一下存成 off，再点回 on', async () => {
  const { root, config } = tempDispatchConfig();
  let electronApp: Awaited<ReturnType<typeof launchApp>>['electronApp'] | undefined;
  try {
    const launched = await launchApp({ env: { FENG_DISPATCH_CONFIG: config } });
    electronApp = launched.electronApp;
    await open(launched.page);
    const page = launched.page;
    const sw = page.locator('[data-settings-key="security.mode"] [role="switch"]');
    await expect(sw).toHaveAttribute('aria-checked', 'true');
    await sw.click();
    await expect(sw).toHaveAttribute('aria-checked', 'false');
    await expect
      .poll(() => page.evaluate(() => window.fengApp.getSettings()))
      .toMatchObject({ values: { 'security.mode': 'off' } });
    await sw.click();
    await expect(sw).toHaveAttribute('aria-checked', 'true');
    await expect
      .poll(() => page.evaluate(() => window.fengApp.getSettings()))
      .toMatchObject({ values: { 'security.mode': 'on' } });
  } finally {
    if (electronApp) await electronApp.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test('截图：S12 三处修法与阅读四档 × 浅深 × 两种宽度', async () => {
  test.setTimeout(240_000);
  test.skip(!capturing('S12'), '设置 CAPTURE_UI_SHOTS=S12（或「第一期」）才截图');
  const directory = shotOutputDir();
  await mkdir(directory, { recursive: true });
  const { root, config } = tempDispatchConfig();
  let electronApp: Awaited<ReturnType<typeof launchApp>>['electronApp'] | undefined;
  try {
    const launched = await launchApp({ env: { FENG_DISPATCH_CONFIG: config } });
    electronApp = launched.electronApp;
    await open(launched.page);
    const page = launched.page;
    // 阅读三项改成滑块，拖不出界；坏值摘要换一个还是数字框的设置（每天几点复查）填越界值摆出来。
    const hour = page.locator('[data-settings-key="memory.reviewHour"] input');
    await hour.fill('99');
    await hour.blur();
    await expect(page.getByTestId('settings-error-summary')).toBeVisible();
    const decoration = await page
      .getByTestId('settings-error-link-memory.reviewHour')
      .evaluate((el) => getComputedStyle(el).textDecorationLine);
    expect(decoration).toContain('underline');
    await prepareShot({ electronApp, page, theme: 'light', width: 1280 });
    await page.screenshot({ path: join(directory, '三处修法-错误摘要链接.png') });
    await hour.fill('3');
    await hour.blur();
    const quiet = page.locator('[data-settings-key="notify.quietHours"]');
    await quiet.locator('[role="switch"]').click();
    await expect(page.getByTestId('settings-quiet-start')).toBeVisible();
    await prepareShot({ electronApp, page, theme: 'light', width: 1280 });
    await quiet.evaluate((el) => el.scrollIntoView({ block: 'center' }));
    await page.waitForTimeout(300);
    await page.screenshot({ path: join(directory, '三处修法-免打扰双框.png') });
    await prepareShot({ electronApp, page, theme: 'light', width: 1280 });
    await page
      .locator('[data-settings-key="security.mode"]')
      .evaluate((el) => el.scrollIntoView({ block: 'center' }));
    await page.waitForTimeout(300);
    await page.screenshot({ path: join(directory, '三处修法-危险动作先拦下.png') });
    // 对话区：先建群和几条消息，再改阅读四档拍主窗口，不拍设置页。
    await groups(page, {
      op: 'createGroup',
      id: 'g-read',
      name: '阅读示例',
      members: [{ id: 'fake-member', label: '假成员（M5）' }],
    });
    await expect(page.getByRole('heading', { name: '阅读示例', level: 2 })).toBeVisible();
    const composer = page.getByRole('textbox', { name: '消息输入框' });
    for (const text of [
      '把这一段的排版调一下，行距松一点，读起来别挤。',
      '读完第一段再看第二段，行宽别超过一屏的三分之二。',
      '第三段用来对比行宽，前后文仍然要能看见。',
      '第四段用来对比行高，行与行之间松一点。',
      '第五段用来对比字号，整段字都变大。',
      '第六段用来对比聚焦档位，只有中间几行清楚。',
    ]) {
      await composer.fill(text);
      await composer.press('Enter');
      await expect(composer).toHaveValue('');
      await page.waitForTimeout(250);
    }
    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog', { name: '设置' })).toHaveCount(0);
    await expect(page.locator('.entry-text').first()).toBeVisible();
    const base = {
      'reading.fontSize': 100,
      'reading.lineHeight': 160,
      'reading.maxWidth': 480,
      'reading.lineFocus': 'off',
    };
    const values = [
      {
        name: '字号150',
        patch: { 'reading.fontSize': 150 },
        property: '--reading-scale',
        value: '1.5',
      },
      {
        name: '行高190',
        patch: { 'reading.lineHeight': 190 },
        property: '--reading-leading',
        value: '1.9',
      },
      {
        name: '行宽640',
        patch: { 'reading.maxWidth': 640 },
        property: '--reading-measure',
        value: '42.666666666666664em',
      },
      {
        name: '行聚焦3',
        patch: { 'reading.lineFocus': '3' },
        property: '--reading-focus',
        value: '3',
      },
    ];
    for (const theme of ['light', 'dark'] as const) {
      for (const width of [1280, 1024]) {
        for (const item of values) {
          await patch(page, { ...base, ...item.patch });
          await waitReading(page, item.property, item.value);
          await prepareShot({ electronApp, page, theme, width });
          const style = await page
            .locator('.entry-text')
            .first()
            .evaluate((el) => {
              const computed = getComputedStyle(el);
              return {
                fontSize: computed.fontSize,
                lineHeight: computed.lineHeight,
                width: el.getBoundingClientRect().width,
              };
            });
          if (item.name === '字号150') expect(parseFloat(style.fontSize)).toBeCloseTo(22.5, 1);
          if (item.name === '行高190')
            expect(parseFloat(style.lineHeight) / parseFloat(style.fontSize)).toBeCloseTo(1.9, 1);
          if (item.name === '行宽640') expect(style.width).toBeLessThanOrEqual(640);
          if (item.name === '行聚焦3')
            await expect(page.locator('.entry.is-dim')).not.toHaveCount(0);
          await page.screenshot({
            path: join(
              directory,
              '阅读-' +
                item.name +
                '-' +
                (theme === 'light' ? '浅色' : '深色') +
                '-' +
                width +
                '.png',
            ),
          });
        }
      }
    }
    // 字号 150 时设置页本身也要整体变大：再开设置、滚到顶拍一张。
    await patch(page, { 'reading.fontSize': 150 });
    await page.keyboard.press('Control+Comma');
    await expect(page.getByRole('dialog', { name: '设置' })).toBeVisible();
    await page.evaluate(() => {
      document.querySelector<HTMLElement>('.settings-page')!.scrollTop = 0;
    });
    await expect
      .poll(() =>
        page.evaluate(() => parseFloat(getComputedStyle(document.documentElement).fontSize)),
      )
      .toBeCloseTo(24, 1);
    await prepareShot({ electronApp, page, theme: 'light', width: 1280 });
    await page.screenshot({ path: join(directory, '阅读-字号150-设置页-浅色-1280.png') });
  } finally {
    if (electronApp) await electronApp.close();
    rmSync(root, { recursive: true, force: true });
  }
});
