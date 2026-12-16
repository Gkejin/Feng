// 覆盖：plugins/dispatch
import { expect, test, type Page } from '@playwright/test';
import { launchApp } from './helpers/appWindow';

type TestWindow = Window & {
  fengApp: Window['fengApp'] & {
    dispatchCommand(payload: Record<string, unknown>): Promise<unknown>;
    groupsCommand(payload: Record<string, unknown>): Promise<unknown>;
  };
};

async function groups(
  page: Page,
  op: string,
  payload: Record<string, unknown> = {},
): Promise<void> {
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

async function dispatch(
  page: Page,
  op: string,
  payload: Record<string, unknown> = {},
): Promise<void> {
  await page.evaluate(
    async ({ op: commandOp, payload: commandPayload }) => {
      await (window as unknown as TestWindow).fengApp.dispatchCommand({
        op: commandOp,
        ...commandPayload,
      });
    },
    { op, payload },
  );
}

/** 换成员接手：任务先进队列、盯上一个成员，再由派活把活交给第二个成员。 */
async function handoffToSecondMember(page: Page): Promise<void> {
  await groups(page, 'createGroup', {
    id: 's28-group',
    name: 'S28 接手群',
    members: [
      { id: 'fake-member', label: '陈默' },
      { id: 'fake', label: '梁书' },
    ],
  });
  await groups(page, 'switchGroup', { groupId: 's28-group' });
  await groups(page, 'createSession', { id: 's28-prev-session', groupId: 's28-group' });
  await groups(page, 'message', {
    id: 's28-prev-message',
    sessionId: 's28-prev-session',
    memberId: 'fake-member',
    role: 'message',
    text: '上一位对话的最后一轮',
    at: Date.now() - 1000,
  });
  await groups(page, 'createSession', { id: 's28-empty-session', groupId: 's28-group' });
  await dispatch(page, 'queue', {
    taskId: 's28-task',
    title: '整理发布说明',
    groupId: 's28-group',
    groupName: 'S28 接手群',
    memberIds: ['fake-member', 'fake'],
    sessionIds: ['s28-prev-session'],
    text: '把这版发布说明整理出来。',
  });
  await dispatch(page, 'handoff', {
    taskId: 's28-task',
    title: '接着整理发布说明',
    memberId: 'fake',
    sessionId: 's28-handoff-session',
  });
}

test('S28 换成员接手：新成员那一轮第一块是接手提示，提要可就地展开看全文', async () => {
  const { electronApp, page } = await launchApp();
  try {
    await expect(page.locator('.statusbar[data-connection="已连接"]')).toBeVisible();
    await page.setViewportSize({ width: 1280, height: 800 });
    await handoffToSecondMember(page);

    const notice = page.locator('[data-kind="handoff"]');
    await expect(notice).toBeVisible();
    // 截图里的上一位对话是空标题：侧栏必须有名字，不能只剩时间。
    const sideTitles = page.locator('.session-list .session-title');
    expect((await sideTitles.allTextContents()).every((title) => title.trim() !== '')).toBe(true);
    await expect(page.locator('[data-session-id="s28-empty-session"] .session-title')).toHaveText(
      '新对话',
    );
    await expect(page.locator('[data-session-id="s28-prev-session"] .session-title')).toHaveText(
      '新对话',
    );
    await expect(notice).toContainText('接手「整理发布说明」');
    await expect(notice).toContainText('上一位是');
    // 提示是新成员那一轮的第一块：排在他说的话前面，不是单独一行。
    const firstBlock = page.locator('[data-entry="turn"] .entry-body > *').first();
    await expect(firstBlock).toHaveAttribute('data-kind', 'handoff');
    await expect(page.locator('[data-entry="turn"]')).toContainText('假成员');

    // 提要默认收着，点开才是它收到的那段话。
    await expect(page.locator('[data-kind="handoff-recap"]')).toHaveCount(0);
    await notice.getByRole('button', { name: '看前情提要' }).click();
    const recap = page.locator('[data-kind="handoff-recap"]');
    await expect(recap).toBeVisible();
    await expect(recap).toContainText('前情提要：');
    await expect(recap).toContainText('任务「整理发布说明」在群 S28 接手群里。');
    await expect(recap).not.toContainText('s28-task');
    await expect(recap).not.toContainText('s28-group');
    await expect(recap).toContainText('已定事项');
    // 展开的就是成员收到的那段话：他第一句里带着同一段提要。云端假成员回话比本机慢，给 30 秒。
    await expect(page.locator('[data-entry="turn"]')).toContainText('请接着做：接着整理发布说明', {
      timeout: 30_000,
    });
    const previous = notice.getByRole('button', { name: '看上一位的记录' });
    await expect(previous).toBeVisible();
    await previous.click();
    // 同一个群也要换当前对话，并加载上一位的消息。
    await expect(page.locator('[data-entry="turn"]')).toContainText('上一位对话的最后一轮');
    await expect(page.locator('[data-kind="handoff"]')).toHaveCount(0);

    const search = page.getByRole('searchbox', { name: '搜索会话和消息' });
    await search.fill('新对话');
    await expect(
      page
        .getByRole('list', { name: '会话的搜索结果' })
        .locator('.session-title')
        .filter({ hasText: '新对话' })
        .first(),
    ).toBeVisible();
  } finally {
    await electronApp.close();
  }
});
