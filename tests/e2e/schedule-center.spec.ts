// 覆盖：plugins/schedule/client/ui
import { expect, test } from '@playwright/test';
import { launchApp, reviewShots } from './helpers/appWindow';

// 走查 80、48：定时任务是中栏整页；一行放做什么、几点、头像、状态点、开关；立即跑一次、改、历次结果；删除先确认。
// 在 Linux 云端没跑过，照 Windows 写好，待本机跑。
test('定时任务页：新建、改、开关、立即跑一次、历次结果、删除前确认', async () => {
  const { electronApp, page } = await launchApp();
  try {
    await expect
      .poll(() => page.evaluate(() => window.fengApp.getHostStatus()))
      .toMatchObject({ connected: true });
    // 逐屏审查截图：CAPTURE_UI_SHOTS 点名「定时任务」才拍，平时跑用例不拍。
    const shot = (subject: string) =>
      reviewShots({ electronApp, page, screen: '定时任务', subject });

    // 入口：命令面板「打开定时任务」开的是中栏整页，不是弹窗；左栏也有这一页的入口。
    await expect(page.getByTestId('open-page-schedule-main')).toBeVisible();
    await page.keyboard.press('Control+k');
    await page.getByRole('combobox', { name: '搜你想做的事' }).fill('定时');
    await page.getByRole('option', { name: '打开定时任务' }).click();
    await expect(page.getByTestId('plugin-page-schedule-main')).toBeVisible();
    await expect(page.getByTestId('plugin-page-title')).toHaveText('定时任务');
    await expect(page.getByRole('dialog')).toHaveCount(0);
    const panel = page.getByTestId('schedule-center');
    await expect(panel).not.toContainText('正在读定时任务');
    await expect(panel).toContainText('还没有定时任务');
    await shot('定时任务-空');

    // 空清单的例子：点一下带进新建弹窗，文字和时间都填好，取消回到空清单。
    await panel.getByRole('button', { name: '每周五下午 5 点汇总这周的文件' }).click();
    const example = page.getByRole('form', { name: '新建定时任务' });
    await expect(example.getByLabel('到点做什么')).toHaveValue(/汇总这周/);
    await expect(example.getByRole('combobox', { name: '多久一次' })).toHaveValue('5');
    await expect(example.getByLabel('几点')).toHaveValue('17:00');
    await expect(example).toContainText('每周五 17:00');
    await expect(example.getByRole('textbox', { name: '自定义时间（高级写法）' })).toBeHidden();
    await example.getByRole('button', { name: '取消' }).click();
    await expect(panel).toContainText('还没有定时任务');

    // 新建：名字、做什么、多久一次加几点；时间说「按这台电脑的时间」，不写时区名。
    await page.getByTestId('schedule-new').click();
    const form = page.getByRole('form', { name: '新建定时任务' });
    await form.getByLabel('名字').fill('测试日报');
    await form.getByLabel('到点做什么').fill('把昨天交回的活汇总成日报');
    await form
      .getByRole('combobox', { name: '多久一次' })
      .selectOption({ label: '工作日（周一到周五）' });
    await expect(form).toContainText('工作日 9:00，按这台电脑的时间');
    await expect(form).not.toContainText(/标准时间|Asia\/|UTC/u);
    // 先清空「几点」：不能马上被 9:00 填回去，cron 也不跟着变。
    await form.getByLabel('几点').fill('');
    await expect(form.getByLabel('几点')).toHaveValue('');
    await form.getByLabel('几点').fill('18:30');
    await expect(form).toContainText('工作日 18:30');
    await form.getByText('高级：自己写定时写法').click();
    await expect(form.getByRole('textbox', { name: '自定义时间（高级写法）' })).toHaveValue(
      '30 18 * * 1-5',
    );
    await shot('定时任务-新建');
    await form.getByRole('button', { name: '保存' }).click();
    await expect(form).toHaveCount(0);

    // 一行：名字、几点、头像、状态点、开关；没有整行小字，补做说法不挂在行上。
    const row = panel.getByRole('listitem').filter({ hasText: '测试日报' });
    await expect(row).toContainText('工作日 18:30');
    await expect(row.getByRole('img', { name: '还没跑过' })).toBeVisible();
    await expect(row.getByRole('switch', { name: '启用定时任务「测试日报」' })).toHaveAttribute(
      'aria-checked',
      'true',
    );
    await expect(row).not.toContainText(/下一次|补做|改成不补|时间（/u);
    await shot('定时任务-列表');

    // 点开那一条：下一次、补跑和历次结果在这里。
    await row.getByRole('button', { name: '测试日报', exact: true }).click();
    await expect(row).toContainText('下一次');
    await expect(row).toContainText('错过了就在开机或醒来后补跑一次');
    await expect(row).toContainText('还没跑过。');

    // 改：更多 → 改…，只改时间和补做；保存后行上跟着变，不删了重建。
    await row.getByRole('button', { name: '「测试日报」的更多操作' }).click();
    await page.getByRole('menuitem', { name: '改…' }).click();
    const edit = page.getByRole('form', { name: '改定时任务' });
    await expect(edit.getByLabel('到点做什么')).toHaveValue('把昨天交回的活汇总成日报');
    await edit.getByLabel('几点').fill('07:45');
    await edit.getByRole('radio', { name: '错过了就不补，等下一次' }).click();
    await shot('定时任务-改');
    await edit.getByRole('button', { name: '保存修改' }).click();
    await expect(edit).toHaveCount(0);
    await expect(row).toContainText('工作日 7:45');
    await expect(row).toContainText('错过了就不补，等下一次');

    // 开关：关掉就暂停；再打开就继续（后端当场跑一次）。
    const toggle = row.getByRole('switch', { name: '启用定时任务「测试日报」' });
    await toggle.click();
    await expect(toggle).toHaveAttribute('aria-checked', 'false');
    await expect(row).toContainText('已暂停');
    await toggle.click();
    await expect(toggle).toHaveAttribute('aria-checked', 'true');

    // 立即跑一次：跑起来了历次结果多一次，没跑成就地写原因；两种都不能没动静。
    await row.getByRole('button', { name: '立即跑一次「测试日报」' }).click();
    await expect(
      row
        .getByRole('button', { name: /点「立即跑一次」跑的/u })
        .or(row.getByTestId('schedule-row-problem')),
    ).toBeVisible({ timeout: 35_000 });
    await shot('定时任务-历次结果');

    // 删除：更多 → 删除…，确认框默认在「不删」；不删还在，删了回到空清单。
    await row.getByRole('button', { name: '「测试日报」的更多操作' }).click();
    await page.getByRole('menuitem', { name: '删除…' }).click();
    const confirm = page.getByRole('alertdialog');
    await expect(confirm).toContainText('删除后到点不再派活');
    await expect(confirm.getByRole('button', { name: '不删' })).toBeFocused();
    await shot('定时任务-删前确认');
    await confirm.getByRole('button', { name: '不删' }).click();
    await expect(row).toBeVisible();
    await row.getByRole('button', { name: '「测试日报」的更多操作' }).click();
    await page.getByRole('menuitem', { name: '删除…' }).click();
    await page.getByRole('alertdialog').getByRole('button', { name: '删除这条定时任务' }).click();
    await expect(panel).toContainText('还没有定时任务');
  } finally {
    await electronApp.close();
  }
});
