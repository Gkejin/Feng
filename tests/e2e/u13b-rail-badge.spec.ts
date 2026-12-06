// 覆盖：全部
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import { launchApp, prepareShot } from './helpers/appWindow';

/**
 * U13b：1024 宽下有 1 件等你处理：任务中心是整页，件数徽标在左栏底「任务中心」入口上（18×16）；
 * 右栏入口条写右栏自己的名字、不带任务件数，图标 24×24；留浅深两色截图。
 */
test('U13b 1024 任务中心入口带件数、右栏入口条不带：文案、徽标与图标尺寸、浅深截图', async () => {
  const { electronApp, page, stderrLines } = await launchApp();
  const out = test.info().outputPath();
  try {
    await expect(page.locator('.statusbar[data-connection="已连接"]')).toBeVisible();

    // 造一条待批 = 等你处理 1 件，左栏底「任务中心」入口显出件数徽标。
    await page.evaluate(async () => {
      const api = (
        window as unknown as {
          fengApp: {
            groupsCommand(p: Record<string, unknown>): Promise<unknown>;
            approvalCommand(p: Record<string, unknown>): Promise<unknown>;
          };
        }
      ).fengApp;
      await api.groupsCommand({ op: 'createGroup', id: 'g-u13b', name: '截图同群' });
      await api.groupsCommand({ op: 'createSession', id: 's-u13b', groupId: 'g-u13b' });
      await api.approvalCommand({
        op: 'enqueue',
        sessionId: 's-u13b',
        taskId: 't-u13b',
        approvalId: 'ap-u13b',
        category: 'delete',
        title: '清掉旧构建目录',
        command: 'del C:\\work\\copy\\build',
        paths: ['C:\\work\\copy\\build'],
        workCopy: 'C:\\work\\copy',
        reversible: false,
        why: '清掉旧构建目录',
        ifNot: '不删会占空间',
        alternative: '先移到回收站',
      });
    });

    await prepareShot({ electronApp, page, theme: 'light', width: 1024 });
    await expect(page.locator('.app')).toHaveAttribute('data-layout', 'medium');
    await expect(page.locator('.rail-text')).toHaveText('对话信息');
    await expect(page.locator('.rail-count')).toHaveCount(0);
    const entryCount = page.getByTestId('open-page-task-board-main').locator('.side-foot-count');
    await expect(entryCount).toHaveText('1');

    // 渲染几何断言：入口条 28 宽贴右缘、纸面与入口条间距 12、左栏入口徽标 18×16、图标 24×24。
    const rail = (await page.locator('.rail').boundingBox())!;
    const center = (await page.locator('.col-center').boundingBox())!;
    const badge = (await entryCount.boundingBox())!;
    const icon = (await page.locator('.rail-icon').boundingBox())!;
    const svg = (await page.locator('.rail-icon .i').boundingBox())!;
    const noScroll = await page.evaluate(
      () => document.documentElement.scrollWidth <= document.documentElement.clientWidth,
    );
    console.log(
      'GEOM',
      JSON.stringify({ rail, centerRight: center.x + center.width, badge, icon, svg, noScroll }),
    );
    console.log('STDERR', JSON.stringify(stderrLines.slice(-10)));
    expect(Math.round(rail.width)).toBe(28);
    expect(Math.round(rail.x + rail.width)).toBe(1024);
    expect(Math.round((rail.x - (center.x + center.width)) * 10) / 10).toBe(12);
    expect(Math.round(badge.width)).toBe(18);
    expect(Math.round(badge.height)).toBe(16);
    expect(Math.round(icon.width)).toBe(24);
    expect(Math.round(icon.height)).toBe(24);
    expect(Math.round(svg.width)).toBe(20);
    expect(Math.round(svg.height)).toBe(20);
    expect(noScroll).toBe(true);

    await page.screenshot({ path: join(out, '任务中心-1024-浅色-带件数.png') });
    await prepareShot({ electronApp, page, theme: 'dark', width: 1024 });
    await page.screenshot({ path: join(out, '任务中心-1024-深色-带件数.png') });
  } finally {
    await electronApp.close();
  }
});
