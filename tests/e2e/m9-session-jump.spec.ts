// 覆盖：plugins/dispatch plugins/task-board
import { expect, test, type Page } from '@playwright/test';
import { launchApp, openTaskCenter } from './helpers/appWindow';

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

async function injectBoard(page: Page, state: Record<string, unknown>): Promise<void> {
  await page.evaluate((detail) => {
    window.dispatchEvent(new CustomEvent('task-board-test-state', { detail }));
  }, state);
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

test('U15 接手提示跨群跳到上一位的目标对话', async () => {
  const { electronApp, page } = await launchApp();
  try {
    await expect(page.locator('.statusbar[data-connection="已连接"]')).toBeVisible();
    await page.setViewportSize({ width: 1440, height: 800 });
    await groups(page, 'createGroup', { id: 'u15-current', name: '当前群' });
    await groups(page, 'createGroup', { id: 'u15-target', name: '上一位的群' });
    await groups(page, 'createSession', { id: 'u15-current-session', groupId: 'u15-current' });
    await groups(page, 'createSession', { id: 'u15-target-session', groupId: 'u15-target' });
    await groups(page, 'message', {
      id: 'u15-current-message',
      sessionId: 'u15-current-session',
      memberId: 'user',
      role: 'user',
      text: '当前群里的对话',
      at: 1000,
    });
    await groups(page, 'message', {
      id: 'u15-target-message',
      sessionId: 'u15-target-session',
      memberId: 'fake-member',
      role: 'message',
      text: '上一位对话的最后一轮',
      at: 2000,
    });
    await groups(page, 'switchGroup', { groupId: 'u15-current' });
    await dispatch(page, 'queue', {
      taskId: 'u15-task',
      title: '跨群接手任务',
      groupId: 'u15-target',
      groupName: '上一位的群',
      memberIds: ['fake-member', 'fake'],
      sessionIds: ['u15-target-session'],
      text: '接着做。',
    });
    await dispatch(page, 'handoff', {
      taskId: 'u15-task',
      title: '接着跨群接手任务',
      memberId: 'fake',
      sessionId: 'u15-handoff-session',
    });

    const notice = page.locator('[data-kind="handoff"]');
    await expect(notice).toBeVisible();
    await expect(page.locator('.group-item[aria-current="true"]')).toContainText('当前群');
    await notice.getByRole('button', { name: '看上一位的记录' }).click();
    await expect(page.locator('.group-item[aria-current="true"]')).toContainText('上一位的群');
    // 对话项只显示标题（U21c），两条对话都还叫「新对话」：按对话 id 认现在开着的是哪条
    await expect(
      page.locator('[data-session-id="u15-target-session"] .session-item'),
    ).toHaveAttribute('aria-current', 'true');
    await expect(page.locator('[data-entry="turn"]')).toContainText('上一位对话的最后一轮');
    await expect(page.locator('[data-kind="handoff"]')).toHaveCount(0);
  } finally {
    await electronApp.close();
  }
});

test('U15 对话不存在时刷新并提示，不静默', async () => {
  const { electronApp, page } = await launchApp();
  try {
    await expect(page.locator('.statusbar[data-connection="已连接"]')).toBeVisible();
    await page.setViewportSize({ width: 1440, height: 800 });
    // 任务中心是独立整页：先打开整页，再灌状态，避免后端 state 覆盖测试状态。
    await openTaskCenter(page);
    await injectBoard(page, {
      tasks: [
        {
          id: 't-missing',
          title: '找不到对话的任务',
          status: 'running',
          groupId: 'g-missing',
          memberIds: ['fake-member'],
          memberId: 'fake-member',
          sessionIds: ['missing-session'],
          createdAt: Date.now(),
        },
      ],
      decisions: [],
    });
    const row = page
      .getByRole('region', { name: '进行中' })
      .getByRole('button', { name: /找不到对话的任务/ });
    await row.click();
    await expect(page.locator('.notice-bar').filter({ hasText: '没能打开这个对话' })).toBeVisible();
  } finally {
    await electronApp.close();
  }
});
