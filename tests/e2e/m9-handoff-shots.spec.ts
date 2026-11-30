// 覆盖：plugins/dispatch
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import {
  launchApp,
  prepareShot,
  shotFileName,
  shotOutputDir,
  SHOT_WIDTHS,
  THEMES,
} from './helpers/appWindow';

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

test('截图：S28 接手提示 · 收着 / 展开提要 · 浅深两色 · 1280 与 1024', async () => {
  // 八张图要走四组主题与宽度，单机连拍会超过默认 60 秒。
  test.setTimeout(180_000);
  const shotDir = shotOutputDir();
  const { electronApp, page } = await launchApp();
  try {
    await expect(page.locator('.statusbar[data-connection="已连接"]')).toBeVisible();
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
    const notice = page.locator('[data-kind="handoff"]');
    await expect(notice).toBeVisible();

    for (const theme of THEMES) {
      for (const width of SHOT_WIDTHS) {
        await prepareShot({ electronApp, page, theme, width });

        await expect(page.locator('[data-kind="handoff-recap"]')).toHaveCount(0);
        await page.screenshot({
          path: join(shotDir, shotFileName('接手提示-收着', theme, width)),
          animations: 'disabled',
        });

        await notice.getByRole('button', { name: '看前情提要' }).click();
        await expect(page.locator('[data-kind="handoff-recap"]')).toBeVisible();
        await page.screenshot({
          path: join(shotDir, shotFileName('接手提示-展开提要', theme, width)),
          animations: 'disabled',
        });
        await notice.getByRole('button', { name: '看前情提要' }).click();
      }
    }
  } finally {
    await electronApp.close();
  }
});
