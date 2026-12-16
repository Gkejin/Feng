// 覆盖：全部
import { expect, test } from '@playwright/test';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { launchApp } from './helpers/appWindow';

/**
 * 装载器没把插件起来时写进 stderr 的几句话里的固定片段（apps/base/src/kernel/loader.ts）；
 * 只认这几句，其余 stderr 噪声不参与断言。原来只认「启动失败」，有个成员插件一直因「缺少服务」被跳过也没拦住。
 */
const PLUGIN_NOT_STARTED = ['启动失败', '缺少服务', '入口加载失败', '没有导出可执行的 apply'];

/**
 * 建群时能勾的成员：风由派活装好时登记，Marvis 自己经消息登记，Claude Code、Codex 是注册表自带的。
 * 派活和驱动都要成员注册表的服务、目录顺序却排在它前面，勾得到才说明它们按依赖排过顺序起来了。
 */
const GROUP_MEMBER_LABELS = ['风', 'Claude Code', 'Codex', 'Marvis'];
/** 上面几家的成员编号：体检按编号报没装。 */
const GROUP_MEMBER_IDS: Readonly<Record<string, string>> = {
  风: 'feng',
  'Claude Code': 'claude',
  Codex: 'codex',
  Marvis: 'marvis',
};

/** 主界面出来后再等这么久：插件装载在握手之后陆续完成，不等就漏掉晚失败的那个。 */
const SETTLE_MS = 5000;

/** 数据文件夹「日志」下各份日志的全部行；目录还没建出来就当没有。 */
function baseLogLines(dataDir: string | undefined): string[] {
  if (dataDir === undefined) return [];
  const dir = join(dataDir, '日志');
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((name) => name.endsWith('.log'))
    .flatMap((name) => readFileSync(join(dir, name), 'utf8').split('\n'));
}

/** 通路自检写给主进程 stderr 的那行，只用来确认这条管道读得到，不参与失败判定。 */
const PROBE_LINE = 'e2e 基座输出通路自检';

test('真实启动时每个插件都起来：没有启动失败、缺服务被跳过的，风和各家成员建群时勾得到', async () => {
  // 握手只等 eager 那 9 个插件，延后组在握手之后串行装；要勾的风、Marvis、Claude Code、Codex 都在延后组，
  // 默认 60 秒装不下、勾不到；这台机器上 180 秒也跑不完一次（19:38 那轮 226 秒才被判超时），
  // 放宽到 300 秒，仍比全套串行总时长小得多。
  test.setTimeout(300_000);
  // 基座的 stderr 经 apps/shell/src/daemon.ts 用管道收进壳，再由壳写到主进程同一条 stderr 上；
  // launchApp 从启动那一刻起收，插件装载早于窗口出来，用例里再接就漏掉那几行（O3 前就漏过）。
  const {
    electronApp,
    page,
    dataDir,
    stderrLines: lines,
    stderrRest,
  } = await launchApp({
    useTempDataDir: true,
  });
  expect(
    electronApp.process().stderr,
    '拿不到基座 stderr：Electron 主进程的 stderr 不是可读管道',
  ).not.toBeNull();
  try {
    // 通路自检：主进程往同一条 stderr 写一行，收不到就说明基座那些行也收不到，别让这条用例假绿。
    await electronApp.evaluate((_electron, mark) => {
      process.stderr.write(`${mark}\n`);
    }, PROBE_LINE);
    await expect
      .poll(() => lines.includes(PROBE_LINE), {
        message: '基座输出通路不通：主进程 stderr 写进去的行收不到',
      })
      .toBe(true);
    await expect(page).toHaveTitle('风');
    await expect(page.locator('.statusbar[data-connection="已连接"]')).toBeVisible();
    await page.waitForTimeout(SETTLE_MS);
    // 最后半行也要算：基座猝死时那一行往往不带换行符。
    // 装载器的告警写进数据文件夹「日志」下的基座日志，不一定上 stderr：两处一起认（2026-12-08 Marvis 插件
    // 开机就「启动失败：ctx.fs is not a function」，只写在日志文件里，这条用例照样绿着）。
    const failures = [...lines, stderrRest(), ...baseLogLines(dataDir)].filter((line) =>
      PLUGIN_NOT_STARTED.some((mark) => line.includes(mark)),
    );
    expect(failures, `基座报了 ${failures.length} 个插件没起来：\n${failures.join('\n')}`).toEqual(
      [],
    );

    // 第一次打开就自动建好「主对话」：左栏有它，中栏是它的空态（6 条示例），不再出「还没有帮手小组」。
    await expect(
      page
        .getByRole('list', { name: '帮手小组列表' })
        .locator('.group-item')
        .filter({ hasText: '主对话' }),
    ).toBeVisible();
    await expect(page.getByRole('heading', { name: '还没有帮手小组' })).toHaveCount(0);
    await expect(page.locator('.first-chat-example')).toHaveCount(6);

    // 新建小组走左栏分区标题「帮手小组」右侧的「新建」。
    await page
      .locator('.side-sec')
      .filter({ hasText: '帮手小组' })
      .getByRole('button', { name: '新建' })
      .click();
    const dialog = page.getByRole('dialog', { name: '新建帮手小组' });
    // 走查 27：体检查出这台电脑上没装的成员不进可选项；没体检、查不了的照旧列出来。
    // 风是自带的，一直勾得到；其余几家按这台电脑的体检结论分：装了的勾得到，没装的不出现。
    const missing = await page.evaluate(async () => {
      const view = await window.fengApp.getDispatchConfig();
      return (view.health?.rows ?? [])
        .filter((row) => {
          const installed = row.checks.find((check) => check.name === 'installed');
          return installed !== undefined && installed.status !== '正常';
        })
        .map((row) => row.id);
    });
    expect(missing, '风是自带的，不会查出没装').not.toContain('feng');
    for (const label of GROUP_MEMBER_LABELS) {
      const box = dialog.getByRole('checkbox', { name: label, exact: true });
      if (missing.includes(GROUP_MEMBER_IDS[label] ?? label)) await expect(box).toHaveCount(0);
      else await expect(box).toBeVisible();
    }
    // 已停用的三家不再出现在名单里。
    for (const label of ['Qoder', 'CodeBuddy', 'DeepSeek Harness']) {
      await expect(dialog.getByRole('checkbox', { name: label, exact: true })).toHaveCount(0);
    }
  } finally {
    await electronApp.close();
  }
});
