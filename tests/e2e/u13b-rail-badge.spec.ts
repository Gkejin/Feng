// 覆盖：全部
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import { launchApp, prepareShot } from './helpers/appWindow';

/** U13b：1024 宽下任务清单有 1 件活，入口条显「任务清单」+件数徽标；验徽标 18×16、图标 24×24，留浅深两色截图。 */
test('U13b 1024 入口条带件数：文案、徽标与图标尺寸、浅深截图', async () => {
  const { electronApp, page, stderrLines } = await launchApp();
  const out = test.info().outputPath();
  try {
    await expect(page.locator('.statusbar[data-connection="已连接"]')).toBeVisible();

    // 造一条待批 = 任务清单 1 件活，使入口条显出「任务清单」和件数徽标。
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
    await expect(page.locator('.rail-text')).toHaveText('任务清单');
    await expect(page.locator('.rail-count')).toHaveText('1');

    // 渲染几何断言（与上回一致）：入口条 28 宽贴右缘、纸面与入口条间距 12、徽标 18×16、图标 24×24。
    const rail = (await page.locator('.rail').boundingBox())!;
    const center = (await page.locator('.col-center').boundingBox())!;
    const badge = (await page.locator('.rail-count').boundingBox())!;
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

    await page.screenshot({ path: join(out, '任务清单-1024-浅色-带件数.png') });
    await prepareShot({ electronApp, page, theme: 'dark', width: 1024 });
    await page.screenshot({ path: join(out, '任务清单-1024-深色-带件数.png') });
  } finally {
    await electronApp.close();
  }
});
