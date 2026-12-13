// 覆盖：plugins/schedule/client/ui
import { expect, test } from '@playwright/test';
import { launchApp, reviewShots } from './helpers/appWindow';

test('定时任务中心：新建、暂停、继续、删除前确认', async () => {
  const { electronApp, page } = await launchApp();
  try {
    await expect
      .poll(() => page.evaluate(() => window.fengApp.getHostStatus()))
      .toMatchObject({ connected: true });
    // 逐屏审查截图：CAPTURE_UI_SHOTS 点名「定时任务」才拍，平时跑用例不拍。
    const shot = (subject: string) =>
      reviewShots({ electronApp, page, screen: '定时任务', subject });
    await page.keyboard.press('Control+k');
    await page.getByRole('combobox', { name: '搜你想做的事' }).fill('定时');
    await page.getByRole('option', { name: '打开定时任务' }).click();
    const panel = page.getByTestId('schedule-center');
    await expect(panel).toBeVisible();
    await expect(panel).not.toContainText('正在读定时任务');
    await expect(panel).toContainText('还没有定时任务。可以从例子开始');
    await shot('定时任务-空');

    // 空清单的例子：点一下带进表单，文字和时间都填好，取消回到空清单。
    await panel.getByRole('button', { name: '每周五下午 5 点汇总这周的文件' }).click();
    const example = panel.getByRole('form', { name: '新建定时任务' });
    await expect(example.getByLabel('到点做什么')).toHaveValue(/汇总这周/);
    await expect(example.getByRole('textbox', { name: '自定义时间（高级写法）' })).toHaveValue(
      '0 17 * * 5',
    );
    await example.getByRole('button', { name: '取消' }).click();
    await expect(panel).toContainText('还没有定时任务');

    await panel.getByRole('button', { name: '新建定时任务' }).click();
    const form = panel.getByRole('form', { name: '新建定时任务' });
    await form.getByLabel('到点做什么').fill('把昨天交回的活汇总成日报');
    await form.getByRole('button', { name: '工作日 09:00' }).click();
    // 界面写时区的本地叫法（t2028）：和 ScheduleCenter 的 timezoneLabel 同一套取法，按测试环境实际的时区算，不写死。
    const zoneLabel = await page.evaluate(() => {
      const zone = Intl.DateTimeFormat().resolvedOptions().timeZone || 'Asia/Shanghai';
      const part = (style: 'longGeneric' | 'long' | 'shortOffset'): string =>
        new Intl.DateTimeFormat('zh-CN', { timeZone: zone, timeZoneName: style })
          .formatToParts(new Date())
          .find((item) => item.type === 'timeZoneName')?.value ?? '';
      const named = [part('longGeneric'), part('long')].find(
        (name) => name !== '' && !/^(?:GMT|UTC)/u.test(name),
      );
      return named ?? part('shortOffset').replace(/^GMT/u, 'UTC');
    });
    await expect(form).toContainText(`工作日 09:00，按这台电脑的时间（${zoneLabel}）`);
    await expect(form).not.toContainText('Asia/');
    await form.getByRole('textbox', { name: '自定义时间（高级写法）' }).fill('30 18 * * 1-5');
    await expect(form).toContainText('工作日 18:30');
    await shot('定时任务-新建');
    await form.getByRole('button', { name: '保存' }).click();

    const row = panel.getByRole('listitem').filter({ hasText: '把昨天交回的活汇总成日报' });
    await expect(row).toContainText('工作日 18:30');
    await expect(row).toContainText('下一次');
    await expect(form).toHaveCount(0);
    await shot('定时任务-列表');

    await row.getByRole('button', { name: '暂停' }).click();
    await expect(row).toContainText('已暂停');
    await row.getByRole('button', { name: '继续' }).click();
    await expect(row).toContainText('下一次');

    await row.getByRole('button', { name: '删除' }).click();
    const confirm = row.getByRole('group', { name: '确认删除' });
    await expect(confirm).toContainText('删除后到点不再派活');
    await shot('定时任务-删前确认');
    await confirm.getByRole('button', { name: '不删' }).click();
    await expect(row).toBeVisible();
    await row.getByRole('button', { name: '删除' }).click();
    await row
      .getByRole('group', { name: '确认删除' })
      .getByRole('button', { name: '删除' })
      .click();
    await expect(panel).toContainText('还没有定时任务');
  } finally {
    await electronApp.close();
  }
});
