// 覆盖：plugins/sample-panel
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import {
  SHOT_WIDTHS,
  THEMES,
  launchApp,
  prepareShot,
  shotFileName,
  shotOutputDir,
  setTheme,
  waitForFonts,
  capturing,
} from './helpers/appWindow';

const capture = capturing('S15');
type State = '命令失败横幅' | '没有插件面板' | '插件没开' | '停写横幅';
type Launched = Awaited<ReturnType<typeof launchApp>>;

async function sendStorageFault(electronApp: Launched['electronApp']): Promise<void> {
  await electronApp.evaluate(({ BrowserWindow }) => {
    BrowserWindow.getAllWindows()[0]?.webContents.send('portable:state-changed', {
      dataRoot: '',
      logsDir: '',
      programRoot: '',
      computerName: '测试机',
      openKind: 'same-computer',
      previousComputerName: null,
      driveChange: null,
      startMenu: 'present',
      storageFault: { type: 'store/fault', code: 'EIO', reason: '写不进去', at: Date.now() },
      dataBlock: null,
    });
  });
}

async function arrange(
  page: Launched['page'],
  electronApp: Launched['electronApp'],
  state: State,
): Promise<void> {
  // 先定成三栏宽，侧栏里的错误态才在画面里；后面 prepareShot 再按 1280/1024 各拍一张。
  await page.setViewportSize({ width: 1280, height: 800 });
  if (state === '命令失败横幅') {
    await page.evaluate(() =>
      window.fengApp.controlPlugin('plugin:unload', 'not-installed').catch(() => undefined),
    );
    await expect(page.locator('.app-command-banner')).toBeVisible();
  } else if (state === '没有插件面板') {
    // 正式启动、插件都正常但没有面板插件：错误卡和「插件面板」标题都不显示。
    await expect(page.locator('[data-kind="no-plugin-panel"]')).toHaveCount(0);
    await expect(page.locator('.col-left').getByText('插件面板', { exact: true })).toHaveCount(0);
  } else if (state === '插件没开') {
    await page.evaluate(() =>
      window.fengApp.patchSettings({ 'plugins.disabled': ['sample-panel'] }),
    );
    // 真机复测第 5 条：用户自己关的插件不出「这次没打开插件」卡（那是启动出岔子才出的）。
    await expect(page.locator('.col-left').getByText('插件面板', { exact: true })).toHaveCount(0);
    await expect(page.locator('[data-kind="no-plugin-panel"]')).toHaveCount(0);
  } else {
    await sendStorageFault(electronApp);
    await expect(page.getByText(/移动硬盘断开了：先停下了写入/)).toBeVisible();
    // 停写时框下不再挂提示条，也不配别的入口。
    await expect(page.locator('.composer-hint')).toHaveCount(0);
  }
}

test.describe('S15 错误态截图', () => {
  test.skip(!capture, '设置 CAPTURE_UI_SHOTS=S15（或「第一期」）才出 S15 示意图');
  const states: readonly State[] = ['命令失败横幅', '没有插件面板', '插件没开', '停写横幅'];
  for (const state of states) {
    test(state, async () => {
      const launch = state === '插件没开' ? { samplePanel: true } : { samplePanel: false };
      const { electronApp, page } = await launchApp(launch);
      try {
        await expect(page.locator('.statusbar[data-connection="已连接"]')).toBeVisible();
        await arrange(page, electronApp, state);
        const dir = shotOutputDir();
        for (const theme of THEMES) {
          for (const width of SHOT_WIDTHS) {
            await prepareShot({ electronApp, page, theme, width });
            await page.screenshot({ path: join(dir, shotFileName(state, theme, width)) });
          }
        }
      } finally {
        await electronApp.close();
      }
    });
  }
});

test('浅深主题确实不同', async () => {
  test.skip(!capture, '设置 CAPTURE_UI_SHOTS=S15（或「第一期」）才跑');
  const { electronApp, page } = await launchApp({ samplePanel: false });
  try {
    await prepareShot({ electronApp, page, theme: 'light', width: 1280 });
    const light = await page.screenshot();
    await setTheme(page, 'dark');
    await waitForFonts(page);
    const dark = await page.screenshot();
    expect(light.equals(dark)).toBe(false);
  } finally {
    await electronApp.close();
  }
});
