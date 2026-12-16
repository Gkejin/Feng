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

/** 左栏底「插件中心」入口打开整页插件中心，等清单读好。 */
async function openPluginCenter(page: Page): Promise<void> {
  await page.getByTestId('open-plugin-center').click();
  await expect(page.getByTestId('plugin-center-page')).toBeVisible();
  await expect(page.locator('.plugin-center-row').first()).toBeVisible();
}

async function open(page: Page): Promise<void> {
  await expect(page.locator(CONNECTED)).toBeVisible();
  await page.keyboard.press('Control+Comma');
  await expect(page.getByRole('dialog', { name: '设置' })).toBeVisible();
  await expect(page.locator('[data-settings-key="wakeLock.enabled"]')).toBeVisible();
}

test('S14：唤醒锁状态跟成员活动与开关走，入口开关在设置页、插件开关在插件中心', async () => {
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
    // 示例插件握手之后才装：等界面拿到它的面板，再发它的事件，免得撞上「还没加载」。
    await expect(page.locator('iframe[title="示例面板"]').first()).toBeAttached();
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

    // 插件开关表搬进了插件中心（b1c2f42）：设置页里不再有。
    await expect(page.locator('[data-settings-key="plugins.disabled"]')).toHaveCount(0);
    await expect(page.locator('.settings-plugin-list')).toHaveCount(0);
    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog', { name: '设置' })).toHaveCount(0);
    await openPluginCenter(page);

    // 随风一起的基础插件：列出来、没有开关，关不了的说明放在组名的悬停提示里（走查第 81 条）。
    const core = page.getByTestId('plugin-center-group-随风一起');
    await expect(core.locator('summary')).toHaveAttribute('title', '关不了，随风一起运行');
    await expect(core.getByTestId('plugin-center-row-core')).toHaveCount(1);
    await expect(core.locator('[role="switch"]')).toHaveCount(0);
    // 基础插件在哪都没有开关：清单里有没有列出来随这次装了哪些，开关一律没有。
    for (const pluginId of ['core', 'butler', 'health', 'settings', 'ui-frame']) {
      await expect(page.getByTestId('plugin-center-switch-' + pluginId)).toHaveCount(0);
    }

    // 装进来的插件照常列出、开关能用。
    await page.getByTestId('plugin-center-search').fill('示例面板');
    const otherSwitch = page.getByTestId('plugin-center-switch-sample-panel');
    await expect(otherSwitch).toBeEnabled();
    await expect(otherSwitch).toHaveAttribute('aria-checked', 'true');
    await expect(otherSwitch).toHaveAccessibleName(/^关掉示例面板/);
    await otherSwitch.click();
    await expect(otherSwitch).toHaveAttribute('aria-checked', 'false');
    await otherSwitch.click();
    await expect(otherSwitch).toHaveAttribute('aria-checked', 'true');
    await page.getByTestId('plugin-page-back').click();

    await open(page);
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

test('S14：插件中心每行名字和说明横排，占满开关左边的宽度', async () => {
  const { root, config } = tempDispatchConfig();
  let electronApp: Awaited<ReturnType<typeof launchApp>>['electronApp'] | undefined;
  try {
    const launched = await launchApp({ env: { FENG_DISPATCH_CONFIG: config } });
    electronApp = launched.electronApp;
    const page = launched.page;
    await expect(page.locator(CONNECTED)).toBeVisible();
    await openPluginCenter(page);
    // 有开关的第一行：名字那栏和开关并排。
    const firstRow = page
      .locator('.plugin-center-row')
      .filter({ has: page.locator('[role="switch"]') })
      .first();
    const check = async (): Promise<void> => {
      const nameBox = await firstRow.locator('.plugin-center-text').boundingBox();
      const labelBox = await firstRow.locator('.plugin-center-name').boundingBox();
      const fontSize = await firstRow
        .locator('.plugin-center-name')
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
