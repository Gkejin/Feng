// 覆盖：全部
import { execFileSync } from 'node:child_process';
import { expect, test } from '@playwright/test';
import { launchApp } from './helpers/appWindow';

test('窗口显示中文占位与连接状态', async () => {
  const { electronApp, page } = await launchApp();
  try {
    await expect(page).toHaveTitle('风');
    await expect(page.getByRole('heading', { name: '风', exact: true })).toBeVisible();
    await expect(
      page.getByRole('heading', { name: '新对话', exact: true, level: 2 }),
    ).toBeVisible();
    await expect(page.getByRole('textbox', { name: '消息输入框' })).toBeVisible();
    await expect(page.locator('.statusbar[data-connection="已连接"]')).toBeVisible();
  } finally {
    await electronApp.close();
  }
});

// 分步写：关窗后那步若再超时，报告里写着卡在哪一步（2026-12-03 有次卡在关窗后 evaluate 上）。
test('关窗后基座仍在托盘运行', async () => {
  test.skip(
    process.env['CI'] === 'true',
    'GitHub runner 的会话没有系统托盘，关窗会直接退回无窗口状态',
  );
  // e2e 默认关窗就连后台一起停（免得临时目录被占）；这条要看正式的「关窗留后台」，关掉那条 e2e 收尾，
  // 后台由 launchApp 的 close 收。没这个开关时用例只能和后台收手抢时间，十次里过不了几次。
  const { electronApp, page } = await test.step('起应用', () =>
    launchApp({ env: { FENG_E2E_KEEP_BASE: '1' } }));
  try {
    const before = await test.step('等第一次连上并记下基座 pid', async () => {
      await expect(page.locator('.statusbar[data-connection="已连接"]')).toBeVisible();
      const status = await page.evaluate(() => window.fengApp.getHostStatus());
      expect(status.pid).toBeGreaterThan(0);
      return status;
    });

    // e2e 的隐藏窗口不进托盘，关窗就走正式的「只退界面」：外壳进程退掉，后台留着。
    // 不能再问窗口可不可见：外壳一退，electronApp.evaluate 没人回，会一直挂到用例超时。
    const shell = electronApp.process();
    const shellExited =
      shell.exitCode !== null
        ? Promise.resolve()
        : new Promise<void>((resolve) => shell.once('exit', () => resolve()));
    // 关窗那句 evaluate 不等回执：外壳在回执前就退了，等它会一直挂着。
    await test.step('关窗口', () => {
      void electronApp
        .evaluate(({ BrowserWindow }) => {
          BrowserWindow.getAllWindows()[0]?.close();
        })
        .catch(() => undefined);
    });

    await test.step('等界面退出', () => shellExited);

    await test.step('基座仍在跑', () => {
      // 关窗后 page 的渲染进程已销毁，再在它上面 page.evaluate 会一直挂着（getHostStatus 的
      // invoke 没人回执），所以改用关窗前记下的 pid 在 Node 侧查进程：还活着就说明基座留着。
      const listing = execFileSync('tasklist', ['/FI', `PID eq ${before.pid}`, '/NH'], {
        encoding: 'utf8',
      });
      expect(listing).toContain(String(before.pid));
    });
  } finally {
    await test.step('关应用', () => electronApp.close());
  }
});

// 2026-11-30 全量里这条超时过一次，报告里只有「超时」看不出卡在哪；单跑、并发重跑 18 遍都没复现。
// 分步写：下次再超时，报告里写着卡在哪一步。
test('基座退出后 3 秒内重启并自动重连', async () => {
  const { electronApp, page } = await test.step('起应用', () => launchApp());
  try {
    const before = await test.step('等第一次连上', async () => {
      await expect(page.locator('.statusbar[data-connection="已连接"]')).toBeVisible();
      const status = await page.evaluate(() => window.fengApp.getHostStatus());
      expect(status.pid).toBeGreaterThan(0);
      return status;
    });

    await test.step('结束基座进程，等换上新的', async () => {
      process.kill(before.pid);
      await expect
        .poll(async () => (await page.evaluate(() => window.fengApp.getHostStatus())).pid, {
          timeout: 3000,
          intervals: [100, 200, 500],
        })
        .not.toBe(before.pid);
    });
    await test.step('等重新连上', async () => {
      await expect(page.locator('.statusbar[data-connection="已连接"]')).toBeVisible();
    });
  } finally {
    await test.step('关应用', () => electronApp.close());
  }
});
