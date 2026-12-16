// 覆盖：plugins/health apps/ui/src/components/health
import { expect, test, type Page } from '@playwright/test';
import { launchApp, pinHealthReport, reviewShots } from './helpers/appWindow';

const VIEWPORT = { width: 1280, height: 800 } as const;

type Launched = Awaited<ReturnType<typeof launchApp>>;

function item(name: string, status: string, detail: string) {
  return {
    name,
    status,
    detail,
    fix: null,
    executablePath: null,
    version: null,
  };
}

function row(id: string, label: string, level: string, status: string, line: string) {
  return {
    id,
    label,
    level,
    status,
    line,
    fix: status === '有问题' ? '按官方安装说明装好后重开风' : null,
    checks: [item('installed', status, status === '正常' ? '已找到' : '没找到')],
  };
}

/** 真机上管家走本机 Magpie 和改走自建模型服务，连上的结果不一样；这份假报告两种都认。 */
function butlerModelRow(connected: boolean) {
  return connected
    ? row(
        'model',
        '主会话的模型',
        'optional',
        '正常',
        '主会话的模型连得上，连的是本机 Magpie（http://127.0.0.1:3425）',
      )
    : row(
        'model',
        '主会话的模型',
        'optional',
        '有问题',
        '主会话的模型连不上：模型服务「我的服务」连不上：密钥不对。修法：去设置 > 模型服务看看',
      );
}

function allNormalReport(butlerConnected = true) {
  const checkedAt = new Date(2026, 0, 1, 8, 41).getTime();
  return {
    checkedAt,
    durationMs: 1800,
    // 句子照 plugins/health/check.mjs 现在写出来的样子：一句带主语的后果话
    rows: [
      row('app', '应用本体', 'required', '正常', '应用本体已经起来了，界面和数据都连得上'),
      row('data-dir', '数据目录', 'required', '正常', '数据目录能读能写，历史和文件都存得下'),
      row(
        'claude',
        'Claude Code',
        'suggested',
        '查不了',
        'Claude Code 装了；登没登录要在它自己的窗口里看',
      ),
      row('codex', 'Codex', 'suggested', '正常', 'Codex 装了，也登录了，能接活'),
      row('feng', '风', 'suggested', '正常', '风能接活'),
      row('marvis', 'Marvis', 'suggested', '查不了', 'Marvis 装了；登没登录要在它自己的窗口里看'),
      row('git', 'Git', 'suggested', '正常', 'Git 装了，工作副本能用'),
      butlerModelRow(butlerConnected),
    ],
    skipped: [],
  };
}

function problemReport() {
  const report = allNormalReport();
  return {
    ...report,
    rows: report.rows.map((entry) => {
      if (entry.id === 'claude') {
        return {
          ...entry,
          status: '有问题',
          line: 'Claude Code 装了，但还没登录，现在用不了它',
          fix: null,
          checks: [item('installed', '正常', '已找到'), item('login', '有问题', '没登录')],
        };
      }
      if (entry.id === 'codex') {
        return {
          ...entry,
          status: '有问题',
          line: '这台电脑上没装 Codex，装好后才能干活',
          fix: 'npm install -g @openai/codex，或按官方安装脚本装好后重开风：https://chatgpt.com/codex/install.sh',
          checks: [item('installed', '有问题', '没找到')],
        };
      }
      return entry;
    }),
  };
}

async function prepareViewport(electronApp: Launched['electronApp'], page: Page): Promise<void> {
  await electronApp.evaluate(({ BrowserWindow }, bounds) => {
    BrowserWindow.getAllWindows()[0]?.setBounds(bounds);
  }, VIEWPORT);
  await page.setViewportSize(VIEWPORT);
  await expect
    .poll(async () =>
      page.evaluate(() => ({
        width: document.documentElement.clientWidth,
        height: document.documentElement.clientHeight,
      })),
    )
    .toEqual(VIEWPORT);
}

async function sendHealthEvent(
  electronApp: Launched['electronApp'],
  payload: Record<string, unknown>,
): Promise<void> {
  await electronApp.evaluate(({ BrowserWindow }, event) => {
    BrowserWindow.getAllWindows()[0]?.webContents.send('host:plugin-event', event);
  }, payload);
}

async function openHealth(page: Page): Promise<void> {
  const section = page.getByTestId('settings-health');
  if (!(await section.isVisible())) {
    await page.keyboard.press('Control+Comma');
    await expect(page.getByRole('dialog', { name: '设置' })).toBeVisible();
  }
  await section.scrollIntoViewIfNeeded();
  await expect(section.locator('[data-kind="health-card"]')).toBeVisible();
}

test('体检卡在设置页打开，报告到了渲染进程，重新检查不崩', async () => {
  test.setTimeout(120_000);
  const launched = await launchApp({});
  try {
    const { page } = launched;
    await prepareViewport(launched.electronApp, page);
    await openHealth(page);
    await expect(page.locator('[data-kind="health-card"]')).toBeVisible();
    await expect(page.locator('[data-kind="health-card"]')).toContainText('体检');
    // 壳连上基座就查过一遍：卡一打开就有结果，界面开得比那次晚也从壳里补上，不停在「还没体检」
    const meta = page.locator('[data-kind="health-card"] .health-head-meta');
    await expect(meta).toContainText('查完', { timeout: 60_000 });
    const checks = async (): Promise<number> =>
      launched.electronApp.evaluate(
        () =>
          (
            globalThis as typeof globalThis & {
              __fengAppDebug?: { healthCheckCount?: number };
            }
          ).__fengAppDebug?.healthCheckCount ?? 0,
      );
    const before = await checks();
    const recheck = page.locator('[data-kind="health-recheck"]');
    await expect(recheck).toBeVisible();
    await recheck.click();
    // 重查真的跑到壳里，跑完照样写「查完」，不是「体检没跑成」
    await expect.poll(checks, { timeout: 30_000 }).toBeGreaterThan(before);
    await expect(meta).toContainText('查完', { timeout: 60_000 });
    await expect(page.locator('[data-kind="health-summary"]')).not.toContainText('没能做完体检');
    await expect(page.locator('body')).toBeVisible();

    // 用假报告验证 health/report 经预加载和渲染进程到达卡片；不断具体行的状态。
    const report = allNormalReport();
    await sendHealthEvent(launched.electronApp, {
      type: 'health/report',
      pluginId: 'health',
      report,
      at: report.checkedAt,
    });
    await expect(page.locator('[data-kind="health-row"]').first()).toBeVisible();
    expect(await page.locator('[data-kind="health-row"]').count()).toBeGreaterThan(0);
  } finally {
    await launched.electronApp.close();
  }
});

test('S36 截图：四种体检状态', async () => {
  test.setTimeout(180_000);
  const launched = await launchApp({});
  try {
    const { page } = launched;
    await prepareViewport(launched.electronApp, page);
    // 先等壳的启动体检跑完：真结果晚到会盖掉下面摆的假报告
    await openHealth(page);
    await expect(page.locator('[data-kind="health-card"] .health-head-meta')).toContainText(
      /查完|没能做完体检/u,
      { timeout: 60_000 },
    );
    const showCard = async (): Promise<void> => {
      if (!(await page.locator('[data-kind="health-summary"]').isVisible())) await openHealth(page);
    };

    const normal = allNormalReport();
    await sendHealthEvent(launched.electronApp, {
      type: 'health/report',
      pluginId: 'health',
      report: normal,
      at: normal.checkedAt,
    });
    // 全正常时顶栏不占位置
    await expect(page.locator('[data-kind="health-trigger"]')).toHaveCount(0);
    await expect(page.locator('[data-kind="health-summary"]')).toHaveText('都正常，可以干活');
    await reviewShots({
      electronApp: launched.electronApp,
      page,
      screen: 'S36',
      subject: 'S36-全正常',
      arrange: showCard,
    });

    const problem = problemReport();
    await sendHealthEvent(launched.electronApp, {
      type: 'health/report',
      pluginId: 'health',
      report: problem,
      at: problem.checkedAt,
    });
    await expect(page.locator('[data-kind="health-trigger"]')).toContainText('1 项要处理');
    await expect(page.locator('[data-kind="health-summary"]')).toContainText('项不处理也能用');
    await reviewShots({
      electronApp: launched.electronApp,
      page,
      screen: 'S36',
      subject: 'S36-有要处理',
      arrange: showCard,
    });

    await sendHealthEvent(launched.electronApp, {
      type: 'health/progress',
      pluginId: 'health',
      done: 3,
      total: 8,
      row: problem.rows[1],
      at: Date.now(),
    });
    // 重查时顶栏照旧报上一份查出的问题，不闪掉；进度在设置页的卡里
    await expect(page.locator('[data-kind="health-trigger"]')).toContainText('1 项要处理');
    await expect(page.locator('[data-kind="health-card"] .health-head-meta')).toContainText('3/8');
    await reviewShots({
      electronApp: launched.electronApp,
      page,
      screen: 'S36',
      subject: 'S36-正在查',
      arrange: showCard,
    });

    // 整张没跑成走壳那条真路：插件交来读不懂的报告，壳原样转，界面报读不懂；空报告是插件卸下，回到还没体检
    await pinHealthReport(launched.electronApp, { rows: '坏数据' });
    await expect(page.locator('[data-kind="health-trigger"]')).toHaveText(
      '没能做完体检：体检报告读不懂。点这里看详情再重查',
    );
    await expect(page.locator('[data-kind="health-summary"]')).toHaveText(
      '没能做完体检：体检报告读不懂。点「重新检查」再试，或点「问风怎么处理」',
    );
    await reviewShots({
      electronApp: launched.electronApp,
      page,
      screen: 'S36',
      subject: 'S36-整张没跑成',
      arrange: showCard,
    });
  } finally {
    await launched.electronApp.close();
  }
});
