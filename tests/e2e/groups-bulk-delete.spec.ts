// 覆盖：plugins/groups/client/ui plugins/groups/server apps/ui/src/host/kit/activity-store.ts
import { expect, test, type Page } from '@playwright/test';
import { launchApp } from './helpers/appWindow';
import { currentSessionRow, sessionList, sessionRow } from './helpers/chat';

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

test('左栏删除改成归档：勾选归档、整批撤销、右键和 Shift+F10 菜单单条归档、撤销跳回原来那条、已归档里恢复和永久删除', async () => {
  test.setTimeout(180_000);
  const { electronApp, page } = await launchApp();
  try {
    await expect(page.locator('.statusbar[data-connection="已连接"]')).toBeVisible();
    await groups(page, 'createGroup', { id: 'g-del', name: '删除测试组', members: ['feng'] });
    await groups(page, 'switchGroup', { groupId: 'g-del' });
    for (let index = 1; index <= 8; index += 1) {
      await groups(page, 'createSession', { id: `del-${index}`, appTitle: `待删对话${index}` });
    }

    // 左栏没有小组这一层，直接列会话；删除统一先进「已归档」，不再有「最近删除」和保留天数。
    const list = sessionList(page);
    const archive = page.getByRole('region', { name: '已归档' });
    await expect(sessionRow(page, '待删对话8')).toBeVisible();
    await expect(page.getByText(/最近删除|7 天/u)).toHaveCount(0);
    await expect(archive.getByRole('button', { name: '已归档 · 0 个' })).toBeVisible();

    // 勾选归档：勾两条归档掉，提示条能整批撤销。
    await page.getByRole('button', { name: '选择', exact: true }).click();
    await list.getByRole('checkbox', { name: '选中「待删对话2」' }).check();
    await list.getByRole('checkbox', { name: '选中「待删对话5」' }).check();
    await expect(page.getByText('已选 2 个')).toBeVisible();
    await page.getByRole('button', { name: '归档选中的' }).click();
    await expect(page.getByText('已归档 2 个会话')).toBeVisible();
    await expect(archive.getByRole('button', { name: '已归档 · 2 个' })).toBeVisible();
    await expect(list.locator('[data-session-id="del-2"]')).toHaveCount(0);
    await page.getByRole('button', { name: '撤销' }).click();
    await expect(archive.getByRole('button', { name: '已归档 · 0 个' })).toBeVisible();
    await expect(list.locator('[data-session-id="del-2"]')).toHaveCount(1);

    // 单条归档：先打开它，右键行出菜单（出在鼠标处），点「归档」；撤销后中栏跳回这条。
    await groups(page, 'createSession', { id: 'del-single', appTitle: '单删对话' });
    const single = list.locator('li[data-session-id="del-single"]');
    await single.locator('.session-item').click();
    await expect(single.locator('.session-item')).toHaveAttribute('aria-current', 'true');
    await single.locator('.session-item').click({ button: 'right' });
    const menu = page.getByRole('list', { name: '「单删对话」的操作' });
    await expect(menu.getByRole('button', { name: '改名' })).toBeVisible();
    await menu.getByRole('button', { name: '归档' }).click();
    const archivedNote = page.getByText('已归档「单删对话」');
    await expect(archivedNote).toBeVisible();
    // 提示条在窗口底部的提示栈里，不夹在左栏列表中间。
    await expect(page.getByTestId('notice-stack').getByText('已归档「单删对话」')).toBeVisible();
    await expect(single).toHaveCount(0);
    await page.getByRole('button', { name: '撤销' }).click();
    await expect(single.locator('.session-item')).toHaveAttribute('aria-current', 'true');

    // 键盘也能开菜单：焦点在行上按 Shift+F10，Esc 收起。
    await single.locator('.session-item').focus();
    await page.keyboard.press('Shift+F10');
    await expect(menu).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(menu).toHaveCount(0);

    // 复审 R18：归档后去看别的会话再点撤销，中栏要跳回被归档的那条，左栏和中栏对得上。
    await single.locator('.session-item').click({ button: 'right' });
    await menu.getByRole('button', { name: '归档' }).click();
    await expect(archivedNote).toBeVisible();
    await sessionRow(page, '待删对话1').click();
    await expect(currentSessionRow(page)).toContainText('待删对话1');
    await page.getByRole('button', { name: '撤销' }).click();
    await expect(single.locator('.session-item')).toHaveAttribute('aria-current', 'true');

    // 已归档里：行菜单能恢复；勾选后永久删除先在原地问一句，焦点先落在「先不删」。
    await groups(page, 'archiveSessions', { sessionIds: ['del-6', 'del-7', 'del-8'] });
    await archive.getByRole('button', { name: '已归档 · 3 个' }).click();
    const archivedList = archive.getByRole('list', { name: '已归档的会话' });
    await expect(archivedList.locator('li[data-session-id]')).toHaveCount(3);
    await archivedList
      .locator('li[data-session-id="del-6"] .session-item')
      .click({ button: 'right' });
    await page
      .getByRole('list', { name: '「待删对话6」的操作' })
      .getByRole('button', { name: '恢复' })
      .click();
    await expect(list.locator('[data-session-id="del-6"]')).toHaveCount(1);
    await expect(archive.getByRole('button', { name: '已归档 · 2 个' })).toBeVisible();

    await archive.getByRole('button', { name: '选择', exact: true }).click();
    await archive.getByRole('button', { name: '全选', exact: true }).click();
    await archive.getByRole('button', { name: '永久删除', exact: true }).click();
    const confirm = archive.getByRole('alertdialog', { name: '永久删除' });
    await expect(confirm).toContainText('永久删除这 2 个会话？');
    await expect(confirm.getByRole('button', { name: '先不删' })).toBeFocused();
    await confirm.getByRole('button', { name: '永久删除' }).click();
    await expect(page.getByText('已永久删除 2 个会话')).toBeVisible();
    await expect(archive.getByRole('button', { name: '已归档 · 0 个' })).toBeVisible();
    await expect(page.locator('[data-session-id="del-7"]')).toHaveCount(0);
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
    await expect(page.locator('[data-session-id="note-1"]')).toHaveCount(0);
    await page.locator('[data-kind="inbox-trigger"]').click();
    await page.getByRole('tab', { name: /新回复/ }).click();
    await expect(note).toHaveCount(0);
  } finally {
    await electronApp.close();
  }
});
