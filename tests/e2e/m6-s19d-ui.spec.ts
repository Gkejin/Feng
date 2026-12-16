// 覆盖：全部
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import {
  SHOT_WIDTHS,
  THEMES,
  launchApp,
  prepareShot,
  shotFileName,
  shotOutputDir,
  capturing,
} from './helpers/appWindow';
import { expectFirstOpen } from './helpers/chat';

const FAKE = { id: 'fake-member', label: '假成员（M5）' };

async function groups(page: Page, payload: Record<string, unknown>): Promise<void> {
  await page.evaluate(async (body) => {
    await window.fengApp.groupsCommand(body);
  }, payload);
}

/** S19d：头部无尾点、前置条件提示是提醒不是错误。排队条（含拖动柄）见 m6-s19b。 */
test('S19d 头部尾点与输入提示', async () => {
  test.setTimeout(120000);
  const { electronApp, page } = await launchApp();
  try {
    await expect(page.locator('.statusbar[data-connection="已连接"]')).toBeVisible();
    // 第一次打开就自动建好一条会话：左栏只有它，中栏是它的空态（6 条示例），不出「还没有会话」。
    await expectFirstOpen(page);

    await groups(page, { op: 'createGroup', id: 'g-empty', name: '接口联调', members: [] });
    // 当前群已经是自动建的「主对话」，新建的群要切过去才看得到。
    await groups(page, { op: 'switchGroup', groupId: 'g-empty' });
    await expect(page.getByRole('heading', { name: '接口联调' })).toBeVisible();
    const meta = (await page.locator('.sheet-meta').first().innerText()).trim();
    expect(meta.endsWith('·')).toBe(false);
    expect(meta).not.toContain('·');
    await expect(page.getByRole('heading', { name: '这个会话还没有能接话的成员' })).toBeVisible();
    await expect(page.getByText('开一个新对话，按设置里定的默认成员接话。')).toBeVisible();
    // 缺成员时给的下一步是开新对话（按设置「新会话默认接谁」接话），不再是去加成员。
    await expect(
      page.locator('.sheet-empty').getByRole('button', { name: '新对话' }),
    ).toBeVisible();
    await expect(page.locator('.composer-hint.is-notice')).toHaveCount(0);
    await expect(page.getByText('这个会话还没有能接话的成员，发了也没人接')).toHaveCount(0);

    // 群里已有消息、成员都被移走：这时才在输入框下挂提示条。
    await groups(page, {
      op: 'createSession',
      id: 's-empty',
      groupId: 'g-empty',
      appTitle: '先记一句',
    });
    await groups(page, {
      op: 'message',
      id: 'm-empty',
      sessionId: 's-empty',
      groupId: 'g-empty',
      memberId: FAKE.id,
      role: 'message',
      text: '先记一句，等人进来接着说。',
      at: Date.now(),
      seq: 1,
    });
    const noMembersHint = page.locator('.composer-hint.is-notice').first();
    await expect(noMembersHint).toContainText('这个会话还没有能接话的成员，发了也没人接');
    await expect(noMembersHint.getByRole('button', { name: '开新对话' })).toBeVisible();
  } finally {
    await electronApp.close();
  }
});

// S19e 两种空状态示意图：CAPTURE_UI_SHOTS=S19e（或「第一期」）才出，浅深两色 × 1280/1024。
test.describe('S19e 空状态截图', () => {
  const capture = capturing('S19e');
  test.skip(!capture, '设置 CAPTURE_UI_SHOTS=S19e（或「第一期」）才出 S19e 示意图');

  for (const state of ['没有群', '群里没有成员'] as const) {
    test(state, async () => {
      const { electronApp, page } = await launchApp();
      try {
        await expect(page.locator('.statusbar[data-connection="已连接"]')).toBeVisible();
        if (state === '群里没有成员') {
          await groups(page, { op: 'createGroup', id: 'g-empty', name: '接口联调', members: [] });
          // 当前群已经是自动建的「主对话」，新建的群要切过去才看得到。
          await groups(page, { op: 'switchGroup', groupId: 'g-empty' });
          await expect(
            page.getByRole('heading', { name: '这个会话还没有能接话的成员' }),
          ).toBeVisible();
        }
        const dir = shotOutputDir();
        for (const theme of THEMES) {
          for (const width of SHOT_WIDTHS) {
            await prepareShot({ electronApp, page, theme, width });
            await page.screenshot({ path: join(dir, shotFileName(state, theme, width)) });
          }
        }
      } finally {
        await electronApp.close();
      }
    });
  }
});
