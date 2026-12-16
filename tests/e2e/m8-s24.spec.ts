// 覆盖：全部
import { expect, test, type Page } from '@playwright/test';
import { launchApp, reviewShots } from './helpers/appWindow';
import { sessionList } from './helpers/chat';

const FAKE = { id: 'fake-member', label: '假成员（M5）' };

type TestWindow = Window & {
  fengApp: Window['fengApp'] & {
    groupsCommand(payload: Record<string, unknown>): Promise<unknown>;
  };
};

async function cmd(page: Page, op: string, payload: Record<string, unknown> = {}): Promise<void> {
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

test('S24 界面：对话列表、自动标题、当前对话、搜索、归档恢复与新对话', async () => {
  const { electronApp, page } = await launchApp();
  try {
    await page.setViewportSize({ width: 1280, height: 800 });
    await expect(page.locator('.statusbar[data-connection="已连接"]')).toBeVisible();
    await cmd(page, 'createGroup', { id: 'g-doc', name: '文档站重构', members: [FAKE] });
    await cmd(page, 'switchGroup', { groupId: 'g-doc' });
    await cmd(page, 'createSession', { id: 's-1', text: '先把导航字段改名' });
    await cmd(page, 'createSession', { id: 's-2', text: '周报自动化这周先别发' });
    await cmd(page, 'createSession', { id: 's-3', appTitle: '接口联调' });

    // 自动标题来自正文首句；成员给的假标题不生效。
    await expect(
      page.locator('.session-list .session-title').filter({ hasText: '先把导航字段改名' }),
    ).toBeVisible();
    await expect(
      page.locator('.session-list .session-title').filter({ hasText: '接口联调' }),
    ).toBeVisible();
    // 当前对话用选中态，不是墨色竖线。
    await expect(page.locator('.session-item[aria-current="true"]')).toHaveCount(1);
    await reviewShots({
      electronApp,
      page,
      screen: 'S24',
      subject: 'S24-对话列表',
    });

    // 搜索会话和消息：会话结果组出现，命中字高亮。
    await page.getByPlaceholder('搜索会话和消息').fill('接口联调');
    await expect(
      page
        .locator('.session-item.search-match .session-title .hit')
        .filter({ hasText: '接口联调' }),
    ).toBeVisible();
    await reviewShots({
      electronApp,
      page,
      screen: 'S24',
      subject: 'S24-搜索',
    });
    // 点一条切到那个对话，搜索框清空。
    await page.locator('.session-item.search-match').first().click();
    await expect(page.getByPlaceholder('搜索会话和消息')).toHaveValue('');

    // 归档当前对话：从默认列表消失，进左栏底部「已归档 · N 个」，恢复后回来。
    await cmd(page, 'archiveSession', { sessionId: 's-3' });
    const archive = page.getByRole('region', { name: '已归档' });
    await expect(archive.getByRole('button', { name: '已归档 · 1 个' })).toBeVisible();
    await expect(
      sessionList(page).locator('.session-title').filter({ hasText: '接口联调' }),
    ).toHaveCount(0);
    await archive.getByRole('button', { name: '已归档 · 1 个' }).click();
    await expect(
      archive
        .getByRole('list', { name: '已归档的会话' })
        .locator('.session-title')
        .filter({ hasText: '接口联调' }),
    ).toBeVisible();
    await reviewShots({
      electronApp,
      page,
      screen: 'S24',
      subject: 'S24-已归档',
    });
    await cmd(page, 'restoreSession', { sessionId: 's-3' });
    await expect(
      page.locator('.session-list .session-title').filter({ hasText: '接口联调' }),
    ).toBeVisible();

    // 新对话按钮与 Ctrl+N。
    await expect(page.getByRole('button', { name: '新对话', exact: true })).toBeVisible();
    await page.keyboard.press('Control+n');
    await expect(page.getByText('说一句要做什么，第一句话就是这个对话的名字')).toBeVisible();
    await reviewShots({
      electronApp,
      page,
      screen: 'S24',
      subject: 'S24-新对话',
    });

    // 当前群没成员时开新对话也不拦：发第一句时按设置「新会话默认接谁」建会话、拉人进来，
    // 所以出的是「新对话」那句，不出缺成员。
    await cmd(page, 'createGroup', { id: 'g-empty', name: '空群' });
    await cmd(page, 'switchGroup', { groupId: 'g-empty' });
    await page.keyboard.press('Control+n');
    await expect(page.getByText('说一句要做什么，第一句话就是这个对话的名字')).toBeVisible();
    await expect(page.getByRole('heading', { name: '这个会话还没有能接话的成员' })).toHaveCount(0);
  } finally {
    await electronApp.close();
  }
});
