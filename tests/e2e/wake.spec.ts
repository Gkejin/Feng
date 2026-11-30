// 覆盖：plugins/butler plugins/health plugins/sample-panel apps/ui/src/components/health apps/ui/src/components/status
import { copyFileSync, mkdtempSync, rmSync } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import {
  launchApp,
  pinHealthReport,
  prepareShot,
  capturing,
  shotOutputDir,
} from './helpers/appWindow';
import { REAL_DISPATCH_CONFIG } from './helpers/realFiles.mjs';

const CONNECTED = '.statusbar[data-connection="已连接"]';

function tempDispatchConfig(): { root: string; config: string } {
  const root = mkdtempSync(join(tmpdir(), 's14-wake-'));
  const config = join(root, '派活配置.json');
  copyFileSync(REAL_DISPATCH_CONFIG, config);
  return { root, config };
}

type ElectronApp = Awaited<ReturnType<typeof launchApp>>['electronApp'];

/** 体检说 Claude Code、Codex 都没登录：只改 e2e 主进程探针里那份结论，不碰真配置。 */
async function reportLoggedOut(electronApp: ElectronApp): Promise<void> {
  // 先等开机那次真体检跑完，免得它回来把注入的结论盖掉
  await expect
    .poll(async () =>
      electronApp.evaluate(
        () =>
          (
            globalThis as typeof globalThis & {
              __fengAppDebug?: { healthCheckCount?: number };
            }
          ).__fengAppDebug?.healthCheckCount ?? 0,
      ),
    )
    .toBeGreaterThanOrEqual(1);
  const check = (name: string, ok: boolean) => ({
    name,
    status: ok ? '正常' : '有问题',
    detail: ok ? '已找到' : '没登录',
    fix: ok ? null : '去登录',
    executablePath: null,
    version: null,
  });
  const rows = [
    ['claude', 'Claude Code'],
    ['codex', 'Codex'],
  ].map(([id, label]) => ({
    id,
    label,
    status: '有问题',
    line: (label ?? '') + '：有问题',
    fix: '去登录',
    checks: [check('installed', true), check('login', false)],
  }));
  // 先等启动体检的真结果落地再换：不等，晚到的真结果会盖掉这份
  await pinHealthReport(electronApp, { checkedAt: Date.now(), rows });
}

async function open(page: Page): Promise<void> {
  await expect(page.locator(CONNECTED)).toBeVisible();
  await page.keyboard.press('Control+Comma');
  await expect(page.getByRole('dialog', { name: '设置' })).toBeVisible();
  await expect(page.locator('[data-settings-key="wakeLock.enabled"]')).toBeVisible();
}

test('S14：唤醒锁状态跟成员活动与开关走，插件清单和入口开关在设置页', async () => {
  const { root, config } = tempDispatchConfig();
  let electronApp: Awaited<ReturnType<typeof launchApp>>['electronApp'] | undefined;
  try {
    const launched = await launchApp({
      env: { FENG_DISPATCH_CONFIG: config },
      // 唤醒锁用例要发示例插件事件，显式装上示例面板夹具。
      samplePanel: true,
    });
    electronApp = launched.electronApp;
    const page = launched.page;
    // 测试环境默认只装五个固定项；拦这一条只读请求造个「装进来的插件」，
    // 用来验别的开关能点。不写任何真配置文件，落盘仍在临时数据目录里。
    await page.route(
      (url) => url.pathname === '/plugins',
      async (route) => {
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ plugins: [{ pluginId: 'sample-panel', title: '示例面板' }] }),
        });
      },
    );
    // 插件清单在 renderer 一加载就去取；拦到之后重载一次，保证这次清单带上假插件。
    await page.reload();
    await open(page);
    const sw = page.locator('[data-settings-key="wakeLock.enabled"] [role="switch"]');
    await expect(sw).toHaveAttribute('aria-checked', 'true');
    await expect(page.getByTestId('settings-wake-status')).toHaveText('现在：都空闲，电脑照常睡');
    await page.evaluate(async () => {
      await window.fengApp.firePluginTestEvent('sample/member-activity', {
        memberId: 'm1',
        active: true,
      });
    });
    await expect(page.getByTestId('settings-wake-status')).toHaveText(
      '现在：1 个成员在干活，电脑不会睡',
    );
    await page.evaluate(async () => {
      await window.fengApp.firePluginTestEvent('sample/member-activity', {
        memberId: 'm1',
        active: false,
      });
    });
    await expect(page.getByTestId('settings-wake-status')).toHaveText('现在：都空闲，电脑照常睡');
    await sw.click();
    await expect(sw).toHaveAttribute('aria-checked', 'false');
    await expect(page.getByTestId('settings-wake-status')).toHaveText('现在：电脑照常睡');
    await sw.click();
    await expect(sw).toHaveAttribute('aria-checked', 'true');

    await expect(page.locator('.settings-plugin-list')).toBeVisible();
    // 标题按规格叫「插件」，旧多行框的标题和说明都不再露出来。
    await expect(
      page.locator(
        '[data-settings-key="plugins.disabled"] > .settings-field-text > .settings-field-label',
      ),
    ).toHaveText('插件');
    await expect(page.getByText('停用的插件编号清单，改动后立即生效')).toHaveCount(0);
    await expect(page.getByText('这个关了应用就用不了')).toHaveCount(5);

    // 五个固定插件：禁用样式 + 点了也切不动。
    for (const pluginId of ['core', 'butler', 'health', 'settings', 'ui-frame']) {
      const fixedSwitch = page.locator('#plugin-' + pluginId);
      await expect(fixedSwitch).toBeDisabled();
      await expect(fixedSwitch).toHaveAttribute('aria-disabled', 'true');
      const before = await fixedSwitch.getAttribute('aria-checked');
      await fixedSwitch.evaluate((el) => (el as HTMLButtonElement).click());
      await expect(fixedSwitch).toHaveAttribute('aria-checked', before ?? 'true');
    }

    // 装进来的插件照常列出、开关能用。
    const otherRow = page.locator('.settings-plugin-row').filter({
      has: page.locator('.settings-field-label', { hasText: '示例面板' }),
    });
    await expect(otherRow).toHaveCount(1);
    const otherSwitch = otherRow.locator('[role="switch"]');
    await expect(otherSwitch).toBeEnabled();
    await expect(otherSwitch).toHaveAttribute('aria-checked', 'true');
    await otherSwitch.click();
    await expect(otherSwitch).toHaveAttribute('aria-checked', 'false');
    await otherSwitch.click();
    await expect(otherSwitch).toHaveAttribute('aria-checked', 'true');

    await expect(page.getByTestId('settings-shortcut')).toHaveAttribute('role', 'switch');
    // 登录入口在成员块里（S34a2b）：体检说哪个成员没登录，那一块就有一个点得到的「去登录 某某」
    await reportLoggedOut(launched.electronApp);
    for (const [id, name] of [
      ['claude', 'Claude Code'],
      ['codex', 'Codex'],
    ] as const) {
      await expect(
        page.locator(`[data-member="${id}"]`).getByRole('button', { name: `去登录 ${name}` }),
      ).toBeEnabled();
    }
    await expect(page.locator('.portable-actions')).toHaveCount(0);
  } finally {
    if (electronApp) await electronApp.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test('S14：字号 150/200 时状态栏收起次要项', async () => {
  const { root, config } = tempDispatchConfig();
  let electronApp: Awaited<ReturnType<typeof launchApp>>['electronApp'] | undefined;
  try {
    const launched = await launchApp({ env: { FENG_DISPATCH_CONFIG: config } });
    electronApp = launched.electronApp;
    const page = launched.page;
    await expect(page.locator(CONNECTED)).toBeVisible();
    await page.evaluate(() => window.fengApp.patchSettings({ 'reading.fontSize': 150 }));
    await expect(page.getByTestId('statusbar-more')).toBeVisible();
    // 连上时连接状态不占位，只剩「更多」；它的外框只装那个按钮，不算
    await expect(page.locator('.statusbar > span:not(.statusbar-more-anchor)')).toHaveCount(0);
    await page.getByTestId('statusbar-more').click();
    await expect(page.locator('.statusbar-more')).toContainText('用量');
    await page.evaluate(() => window.fengApp.patchSettings({ 'reading.fontSize': 200 }));
    await expect(page.getByTestId('statusbar-more')).toBeVisible();
    // 200% 缩放下状态栏已按规格收起多余项，底边只差一个亚像素；留 1px 容差不把缩放浮点误差当成放不下。
    const fits = await page
      .locator('.statusbar')
      .evaluate((el) => el.getBoundingClientRect().bottom <= window.innerHeight + 1);
    expect(fits).toBe(true);
  } finally {
    if (electronApp) await electronApp.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test('S14：插件清单名字和说明横排，占满开关左边的宽度', async () => {
  const { root, config } = tempDispatchConfig();
  let electronApp: Awaited<ReturnType<typeof launchApp>>['electronApp'] | undefined;
  try {
    const launched = await launchApp({ env: { FENG_DISPATCH_CONFIG: config } });
    electronApp = launched.electronApp;
    await open(launched.page);
    const page = launched.page;
    await expect(page.locator('.settings-plugin-list')).toBeVisible();
    const firstRow = page.locator('.settings-plugin-row').first();
    const check = async (): Promise<void> => {
      const nameBox = await firstRow.locator('.settings-field-text').boundingBox();
      const labelBox = await firstRow.locator('.settings-field-label').boundingBox();
      const fontSize = await firstRow
        .locator('.settings-field-label')
        .evaluate((el) => Number.parseFloat(getComputedStyle(el).fontSize));
      expect(nameBox).not.toBeNull();
      expect(labelBox).not.toBeNull();
      // 名字那栏至少放得下几个字，不能被开关挤成一字宽。
      expect(nameBox!.width).toBeGreaterThanOrEqual(fontSize * 4);
      // 名字只占一行，没折成竖排。
      expect(labelBox!.height).toBeLessThanOrEqual(fontSize * 1.8);
    };
    for (const width of [1280, 1024]) {
      await page.setViewportSize({ width, height: 800 });
      await check();
    }
    await page.evaluate(() => window.fengApp.patchSettings({ 'reading.fontSize': 150 }));
    await page.waitForTimeout(100);
    await check();
    await page.evaluate(() => window.fengApp.patchSettings({ 'reading.fontSize': 200 }));
    await page.waitForTimeout(100);
    await check();
  } finally {
    if (electronApp) await electronApp.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test('截图：S14 通用组浅深两色 1280/1024', async () => {
  test.setTimeout(240_000);
  test.skip(!capturing('S14'), '设置 CAPTURE_UI_SHOTS=S14（或「第一期」）才截图');
  const directory = shotOutputDir();
  await mkdir(directory, { recursive: true });
  const { root, config } = tempDispatchConfig();
  let electronApp: Awaited<ReturnType<typeof launchApp>>['electronApp'] | undefined;
  try {
    const launched = await launchApp({ env: { FENG_DISPATCH_CONFIG: config } });
    electronApp = launched.electronApp;
    await open(launched.page);
    const page = launched.page;
    const wakeSwitch = page.locator('[data-settings-key="wakeLock.enabled"] [role="switch"]');
    // 每张截图先把要拍的那一项滚到可视区中间，画面里一眼就能看到文件名说的东西。
    const showWakeLock = async (): Promise<void> => {
      await page
        .locator('[data-settings-key="wakeLock.enabled"]')
        .evaluate((el) => el.scrollIntoView({ block: 'center', inline: 'nearest' }));
    };
    const states = [
      {
        name: '唤醒锁开',
        action: async () => {
          if ((await wakeSwitch.getAttribute('aria-checked')) !== 'true') await wakeSwitch.click();
          await showWakeLock();
        },
      },
      {
        name: '唤醒锁关',
        action: async () => {
          if ((await wakeSwitch.getAttribute('aria-checked')) === 'true') await wakeSwitch.click();
          await showWakeLock();
        },
      },
      {
        name: '插件清单',
        action: async () => {
          await page.locator('.settings-plugin-list').scrollIntoViewIfNeeded();
        },
      },
      {
        name: '开始菜单入口',
        action: async () => {
          await page.getByTestId('settings-shortcut').scrollIntoViewIfNeeded();
        },
      },
    ];
    for (const theme of ['light', 'dark'] as const) {
      for (const width of [1280, 1024]) {
        for (const state of states) {
          await prepareShot({ electronApp, page, theme, width });
          await state.action();
          await page.screenshot({
            path: join(
              directory,
              '通用-' +
                state.name +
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
  } finally {
    if (electronApp) await electronApp.close();
    rmSync(root, { recursive: true, force: true });
  }
});
