// 覆盖：plugins/groups/client/ui plugins/groups/server apps/ui/src/host/kit/activity-store.ts
import { expect, test, type Page } from '@playwright/test';
import { launchApp } from './helpers/appWindow';

type TestWindow = Window & {
  fengApp: Window['fengApp'] & {
    groupsCommand(payload: Record<string, unknown>): Promise<unknown>;
  };
};

async function groups(page: Page, op: string, payload: Record<string, unknown> = {}) {
  await page.evaluate(
    async ({ op: commandOp, payload: commandPayload }) => {
      await (window as unknown as TestWindow).fengApp.groupsCommand({
        op: commandOp,
        ...commandPayload,
      });
    },
    { op, payload },
  );
}

test('左栏批量删除：勾选删除、整批撤销、全部删除、按小组清空最近删除、单删撤销、小组改名移出与删整个小组', async () => {
  test.setTimeout(180_000);
  const { electronApp, page } = await launchApp();
  try {
    await expect(page.locator('.statusbar[data-connection="已连接"]')).toBeVisible();
    // 一次删很多时先问一次；清空最近删除也问，这里都点确定。
    page.on('dialog', (dialog) => void dialog.accept());

    await groups(page, 'createGroup', { id: 'g-del', name: '删除测试组', members: ['feng'] });
    await groups(page, 'switchGroup', { groupId: 'g-del' });
    for (let index = 1; index <= 8; index += 1) {
      await groups(page, 'createSession', { id: `del-${index}`, appTitle: `待删对话${index}` });
    }

    const list = page.getByRole('list', { name: '「删除测试组」的对话' });
    const rows = list.locator('li[data-session-id]');
    await expect(list.getByRole('button', { name: '其余对话 · 3 个' })).toBeVisible();

    // 勾选删除：进勾选后 8 条全列出来，勾两条删掉。
    await list.getByRole('button', { name: '选择', exact: true }).click();
    await expect(rows).toHaveCount(8);
    await list.getByRole('checkbox', { name: '选中「待删对话2」' }).check();
    await list.getByRole('checkbox', { name: '选中「待删对话5」' }).check();
    await expect(list.getByText('已选 2 个')).toBeVisible();
    await list.getByRole('button', { name: '删除选中的' }).click();
    await expect(page.getByText('已把 2 个对话移到最近删除，7 天内可以恢复')).toBeVisible();
    await expect(list.getByRole('button', { name: '最近删除 · 2 个' })).toBeVisible();

    // 整批撤销：两条都回来。
    await page.getByRole('button', { name: '撤销' }).click();
    await expect(list.getByRole('button', { name: /最近删除/u })).toHaveCount(0);

    // 全部删除：这个小组 8 条都进最近删除，小组还在。
    await list.getByRole('button', { name: '删除「删除测试组」的全部 8 个对话' }).click();
    await expect(page.getByText('已把「删除测试组」的 8 个对话移到最近删除')).toBeVisible();
    await expect(list.locator('li[data-session-id] .session-item:not(.is-trashed)')).toHaveCount(0);
    await list.getByRole('button', { name: '最近删除 · 8 个' }).click();
    await expect(list.getByRole('list', { name: '最近删除' }).locator('li')).toHaveCount(8);

    // 按小组清空最近删除：彻底删掉，入口跟着消失。
    await list.getByRole('button', { name: '清空最近删除' }).click();
    await expect(list.getByRole('button', { name: /最近删除/u })).toHaveCount(0);
    await expect(page.getByRole('button', { name: /^删除测试组/u })).toBeVisible();

    // 删单个对话：行菜单「删除」进最近删除，提示条撤销拿回来。
    // 先打开它再删：撤销后中栏要跳回这条，不停在删时换过去的「新对话」（2026-12-14 真机走查）。
    await groups(page, 'createSession', { id: 'del-single', appTitle: '单删对话' });
    const single = list.locator('li[data-session-id="del-single"]');
    await single.locator('.session-item').click();
    await expect(single.locator('.session-item')).toHaveAttribute('aria-current', 'true');
    // 右键行出菜单（「⋯」按钮只在悬停时露出来）。
    await single.locator('.session-item').click({ button: 'right' });
    await page
      .getByRole('list', { name: '「单删对话」的操作' })
      .getByRole('button', { name: '删除' })
      .click();
    const deletedNote = page.getByText('已把「单删对话」移到最近删除，7 天内可以恢复');
    // 真机复测第 7 条：提示条一点删除就出，不等后台回话（以前删完 2 秒还没出来）。
    await expect(deletedNote).toBeVisible({ timeout: 1_000 });
    // 提示条在窗口底部的提示栈里，不夹在左栏小组列表中间。
    await expect(page.getByTestId('notice-stack').getByText('移到最近删除')).toBeVisible();
    await expect(page.getByText('移到最近删除')).toHaveCount(1);
    await page.getByRole('button', { name: '撤销' }).click();
    await expect(
      list.locator('li[data-session-id="del-single"] .session-item:not(.is-trashed)'),
    ).toHaveCount(1);
    await expect(single.locator('.session-item')).toHaveAttribute('aria-current', 'true');

    // 复审 R18：删完切去别的小组再点撤销，要切回它所在的小组，中栏和左栏对得上。
    await single.locator('.session-item').click({ button: 'right' });
    await page
      .getByRole('list', { name: '「单删对话」的操作' })
      .getByRole('button', { name: '删除' })
      .click();
    await expect(deletedNote).toBeVisible();
    await page
      .getByRole('list', { name: '帮手小组列表' })
      .locator('.group-item')
      .filter({ hasText: '主对话' })
      .click();
    await expect(page.getByRole('heading', { name: '主对话', level: 2 })).toBeVisible();
    await page.getByRole('button', { name: '撤销' }).click();
    await expect(page.getByRole('heading', { name: /^删除测试组/u, level: 2 })).toBeVisible();
    await expect(single.locator('.session-item')).toHaveAttribute('aria-current', 'true');

    // 小组设置：改名、移出成员，命令都要过外壳白名单（2026-12-14 真应用里被拦过）。
    await page.getByRole('button', { name: '小组设置' }).first().click();
    const settings = page.getByRole('dialog', { name: /小组设置/u });
    await settings.locator('#group-settings-name').fill('删除测试组改名');
    await settings.getByRole('button', { name: '保存名称' }).click();
    // 对话框开着时背后是读屏隐藏的：看对话框标题跟着改了名。
    await expect(page.getByRole('dialog', { name: /删除测试组改名/u })).toBeVisible();
    await settings
      .getByRole('button', { name: /^把.+移出小组$/u })
      .first()
      .click();
    await expect(settings.getByText('小组里还没有成员')).toBeVisible();

    // 删整个小组：走小组设置里的「删除小组」。
    await settings.getByRole('button', { name: '删除小组' }).click();
    await settings.getByRole('button', { name: '确定删除' }).click();
    await expect(page.getByRole('button', { name: /^删除测试组/u })).toHaveCount(0);
    await expect(page.getByRole('button', { name: /^删除测试组改名/u })).toHaveCount(0);
  } finally {
    await electronApp.close();
  }
});

test('删小组：指向这个小组对话的通知跟着清掉，不留着点了打不开', async () => {
  test.setTimeout(120_000);
  const { electronApp, page } = await launchApp();
  try {
    await expect(page.locator('.statusbar[data-connection="已连接"]')).toBeVisible();
    await groups(page, 'createGroup', { id: 'g-note', name: '通知测试组', members: ['feng'] });
    await groups(page, 'switchGroup', { groupId: 'g-note' });
    await groups(page, 'createSession', { id: 'note-1', appTitle: '有回复的对话' });
    // 成员回了一句：走后台同一个收件箱入口记一条「新回复」，指向这个小组的这条对话。
    await groups(page, 'inboxUpsert', {
      sessionId: 'note-1',
      groupId: 'g-note',
      memberId: 'feng',
      kind: 'unread',
      message: '这一句是成员回的',
    });
    await page.locator('[data-kind="inbox-trigger"]').click();
    await page.getByRole('tab', { name: /新回复/ }).click();
    const note = page.locator('[data-kind="inbox-item"]').filter({ hasText: '这一句是成员回的' });
    await expect(note).toHaveCount(1);
    await page.keyboard.press('Escape');

    await groups(page, 'deleteGroup', { groupId: 'g-note' });
    await expect(page.getByRole('button', { name: /^通知测试组/u })).toHaveCount(0);
    await page.locator('[data-kind="inbox-trigger"]').click();
    await page.getByRole('tab', { name: /新回复/ }).click();
    await expect(note).toHaveCount(0);
  } finally {
    await electronApp.close();
  }
});
