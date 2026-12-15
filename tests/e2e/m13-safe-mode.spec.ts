// 覆盖：plugins/butler plugins/health apps/ui/src/components/health apps/ui/src/components/recovery
import { mkdtempSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, type ElectronApplication, type Page } from '@playwright/test';
/**
 * 不从 apps/base/src/start-mode 静态导入（t2227）。
 * Playwright 会把经 pnpm 链接的 @feng/contracts dist 当用户代码转成 CJS；全量按 worker 分配时
 * 先由这套用例把 start-mode.ts 拉进转译链，后面别的用例 require 到 './acp.js' 就报
 * 「request for './acp.js' is from a module not been linked」，单跑却永远绿。
 * 改成运行时动态 import 编好的 CJS，不进测试转译链。
 */
function startModeHelpers(): StartModeHelpers {
  return requireFromHere('../../apps/base/dist/start-mode.js') as StartModeHelpers;
}
import {
  launchApp,
  setTheme,
  THEMES,
  type Theme,
  capturing,
  shotFileName,
  shotOutputDir,
} from './helpers/appWindow';
import { evaluateOrSkip } from './helpers/baseBridge';

const requireFromHere = createRequire(import.meta.url);

const VIEWPORTS = [
  { width: 1280, height: 800 },
  { width: 1024, height: 768 },
] as const;

/** 运行时从编好的 CJS 里取的那三样；结构照 apps/base/src/start-mode.ts 的签名写。 */
interface StartModeHelpers {
  readonly LAST_GOOD_CONFIG_FILE_NAME: string;
  readonly SAFE_MODE_PLUGIN_IDS: readonly string[];
  writeLastGoodConfig: (options: {
    configPath: string;
    pluginsDir: string;
    pluginIds: readonly string[];
    now: () => number;
  }) => Promise<void>;
}

/** 给 last-good 档造一份固定时间、指纹匹配当前插件的上次可用配置。 */
async function createLastGoodDataDir(): Promise<string> {
  const { LAST_GOOD_CONFIG_FILE_NAME, SAFE_MODE_PLUGIN_IDS, writeLastGoodConfig } =
    startModeHelpers();
  const dataDir = mkdtempSync(join(tmpdir(), 'pa-e2e-s37-lastgood-'));
  await writeLastGoodConfig({
    configPath: join(dataDir, LAST_GOOD_CONFIG_FILE_NAME),
    pluginsDir: join(process.cwd(), 'plugins'),
    pluginIds: SAFE_MODE_PLUGIN_IDS,
    now: () => new Date(2026, 10, 20, 14, 3).getTime(),
  });
  return dataDir;
}

/** 把窗口与 CSS 视口都定到同一尺寸，避免系统边框让 1024 变成窄档。 */
async function prepareViewport(
  electronApp: ElectronApplication,
  page: Page,
  viewport: { readonly width: number; readonly height: number },
): Promise<void> {
  await electronApp.evaluate(({ BrowserWindow }, bounds) => {
    BrowserWindow.getAllWindows()[0]?.setBounds(bounds);
  }, viewport);
  await page.setViewportSize(viewport);
  await expect
    .poll(async () =>
      page.evaluate(() => ({
        width: document.documentElement.clientWidth,
        height: document.documentElement.clientHeight,
      })),
    )
    .toEqual(viewport);
  await page.evaluate(() => {
    document.documentElement.scrollTop = 0;
    document.body.scrollTop = 0;
    for (const node of document.querySelectorAll<HTMLElement>(
      '.side-scroll, .index-scroll, .settings-page',
    )) {
      node.scrollTop = 0;
    }
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
  });
  await page.evaluate(() => document.fonts.ready);
  await page.mouse.move(-1, -1);
}

/** 截图固定动作。 */
async function captureState(
  electronApp: ElectronApplication,
  page: Page,
  state: string,
  viewport: { readonly width: number; readonly height: number },
  theme: Theme,
): Promise<void> {
  await setTheme(page, theme);
  await prepareViewport(electronApp, page, viewport);
  await page.screenshot({
    path: join(shotOutputDir(), shotFileName(state, theme, viewport.width)),
    animations: 'disabled',
    caret: 'hide',
  });
}

async function captureAllSizes(
  electronApp: ElectronApplication,
  page: Page,
  state: string,
): Promise<void> {
  if (!capturing('S37')) return;
  for (const viewport of VIEWPORTS) {
    for (const theme of THEMES) {
      await captureState(electronApp, page, state, viewport, theme);
    }
  }
}

async function readHostStatus(page: Page) {
  return evaluateOrSkip(page, () => {
    if (window.fengApp === undefined) return undefined;
    return window.fengApp.getHostStatus();
  });
}

async function waitForStartMode(
  page: Page,
  mode: string,
  timeout: number,
  message: string,
  requireConnected = true,
): Promise<void> {
  await expect
    .poll(
      async () => {
        const status = await readHostStatus(page);
        return requireConnected && status?.connected !== true ? '' : (status?.startMode ?? '');
      },
      { timeout, intervals: [500], message },
    )
    .toBe(mode);
}

async function assertStatusChip(page: Page, chipText: string): Promise<void> {
  await expect(page.getByTestId('safe-mode-chip')).toHaveText(chipText);
}

async function assertRecoveryLayout(
  page: Page,
  skippedCount: number,
  chipText: string,
): Promise<void> {
  await expect(page.getByTestId('safe-mode-nav')).toBeVisible();
  await expect(page.getByTestId('safe-mode-nav').locator('button')).toHaveText([
    '主会话',
    '体检',
    '设置',
  ]);
  await expect(page.getByTestId('safe-skipped')).toBeVisible();
  await expect(page.getByTestId('safe-skipped-summary')).toHaveText(
    skippedCount === 0 ? '插件都启动了' : skippedCount + ' 个，清单在下面',
  );
  await expect(page.getByTestId('safe-skipped-item')).toHaveCount(skippedCount);
  await expect(page.getByTestId('safe-mode-center')).toBeVisible();
  await expect(page.locator('[data-kind="health-card"]')).toBeVisible();
  await expect(page.getByTestId('safe-butler-fallback')).toContainText(
    '没能启动主会话：原因记在日志里。先点上方提示里的「回到正常启动」',
  );
  await assertStatusChip(page, chipText);
}

async function assertSettingsEntry(page: Page): Promise<void> {
  await page.getByTestId('safe-nav-settings').click();
  await expect.poll(() => page.evaluate(() => window.location.hash)).toBe('#/settings/theme');
  await expect(page.locator('.settings-page')).toBeVisible();
  // 安全模式也留着体检：设置页里那一块要在，只断存在，不断具体几项。
  await expect(
    page.getByTestId('settings-health').locator('[data-kind="health-card"]'),
  ).toBeAttached();
}

/**
 * 造崩开关只在 e2e 里生效（launchApp 会给 FENG_E2E_HIDDEN=1），
 * 所以这里靠 FENG_TEST_CRASH 让基座在指定档位装完插件就退出，
 * 逼壳走降档：normal 起不来 → last-good → safe。
 */
test('normal 档起不来时，应用退到 last-good 档起来', async () => {
  test.setTimeout(180_000);
  const dataDir = await createLastGoodDataDir();
  const { electronApp, page } = await launchApp({
    useTempDataDir: false,
    env: {
      FENG_DATA_DIR: dataDir,
      FENG_TEST_CRASH: 'normal',
      FENG_START_MODE_FAILURES: '1',
    },
    skipConnectionWait: true,
  });
  try {
    await prepareViewport(electronApp, page, VIEWPORTS[0]);
    await waitForStartMode(page, 'last-good', 60_000, '应用没有在 last-good 档起来');

    const status = await readHostStatus(page);
    if (status === undefined) throw new Error('没拿到宿主状态');
    const banner = page.getByTestId('recovery-banner');
    // 退到 last-good 后壳要先跟基座连上，界面才拿到宿主状态；本机负载高时 10 秒不够（实测 15 秒上下）。
    await expect(banner).toBeVisible({ timeout: 30_000 });
    await expect(banner).toHaveAttribute('data-mode', 'last-good');
    await expect(page.getByTestId('recovery-banner-title')).toHaveText('上次没启动起来');
    await expect(banner).toContainText('这次用的是 11-20 14:03 那份能用的配置');
    await expect(page.getByTestId('recovery-back-to-normal')).toBeVisible();
    await expect(page.getByTestId('recovery-toggle-detail')).toHaveText('看是哪里出了问题');
    await expect(page.getByTestId('recovery-banner-detail')).toHaveCount(0);

    await expect(page.getByTestId('safe-mode-nav')).toHaveCount(0);
    await expect(page.getByTestId('safe-mode-center')).toHaveCount(0);
    await expect(page.getByTestId('safe-skipped')).toHaveCount(0);
    await expect(page.locator('.app-command-banner')).toHaveCount(0);
    await assertStatusChip(page, '当前：已退回上次可用配置');
    await captureAllSizes(electronApp, page, '上次可用配置-横幅收起');

    await page.getByTestId('recovery-toggle-detail').click();
    await expect(page.getByTestId('recovery-toggle-detail')).toHaveText('收起');
    const detail = page.getByTestId('recovery-banner-detail');
    await expect(detail).toBeVisible();
    await expect(detail).toContainText('这次没启动的插件');
    await captureAllSizes(electronApp, page, '上次可用配置-横幅展开');
  } finally {
    await electronApp.close();
    rmSync(dataDir, { recursive: true, force: true });
  }
});

test('normal 与 last-good 都起不来时，只剩安全模式的插件组', async () => {
  test.setTimeout(180_000);
  const { electronApp, page } = await launchApp({
    useTempDataDir: true,
    env: {
      FENG_TEST_CRASH: 'normal,last-good',
      FENG_START_MODE_FAILURES: '1',
    },
    skipConnectionWait: true,
  });
  try {
    await prepareViewport(electronApp, page, VIEWPORTS[0]);
    await waitForStartMode(page, 'safe', 90_000, '应用没有在 safe 档起来');

    const status = await readHostStatus(page);
    if (status === undefined) throw new Error('没拿到宿主状态');
    expect(status.status).toBe('running');

    const banner = page.getByTestId('recovery-banner');
    await expect(banner).toBeVisible();
    await expect(banner).toHaveAttribute('data-mode', 'safe');
    await expect(page.getByTestId('recovery-banner-title')).toHaveText('安全模式');
    await expect(banner).toContainText('只开了主会话、体检和设置，别的插件这次没加载。原因：');
    await expect(page.getByTestId('recovery-back-to-normal')).toBeVisible();

    await assertRecoveryLayout(page, status.skippedPlugins.length, '当前：安全模式');
    await captureAllSizes(electronApp, page, '安全模式三栏');

    // 安全模式只留 settings/ui-frame/health/butler：示例面板这类业务插件不该被装。
    await expect(page.locator('iframe[title="示例面板"]')).toHaveCount(0);
    // 主界面本身由 ui-frame 提供，还在就说明最小集合是够撑起界面的。
    await expect(page.locator('body')).toBeVisible();
    await expect(page.locator('.app-command-banner')).toHaveCount(0);
    await assertSettingsEntry(page);
  } finally {
    await electronApp.close();
  }
});

test('安全模式下回到正常启动后，退档横幅和档位标记都消失', async () => {
  test.setTimeout(240_000);
  const { electronApp, page } = await launchApp({
    useTempDataDir: true,
    skipConnectionWait: true,
  });
  try {
    await waitForStartMode(page, 'normal', 90_000, '宿主没报 normal 档', false);
    await expect(page.locator('.statusbar')).toBeVisible({ timeout: 90_000 });
    await expect(page.getByTestId('recovery-banner')).toHaveCount(0);
    const switched = await page.evaluate(() => window.fengApp.switchStartMode('safe'));
    expect(switched).toBe(true);
    await waitForStartMode(page, 'safe', 90_000, '应用没有切到 safe 档');

    await expect(page.getByTestId('recovery-banner')).toBeVisible({ timeout: 30_000 });
    await page.getByTestId('recovery-back-to-normal').click();
    await expect(page.getByTestId('recovery-banner')).toBeHidden({ timeout: 90_000 });
    await expect(page.getByText('已回到正常启动')).toBeVisible({ timeout: 10_000 });
    await expect(page.getByTestId('safe-mode-chip')).toHaveCount(0);
    await expect(page.locator('.app-command-banner')).toHaveCount(0);
    await waitForStartMode(page, 'normal', 90_000, '回到正常启动后档位没恢复');

    await captureAllSizes(electronApp, page, '回到正常启动-状态栏');
  } finally {
    await electronApp.close();
  }
});
