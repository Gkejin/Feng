// 覆盖：全部
import { expect, test, type Page } from '@playwright/test';
import { launchApp } from './helpers/appWindow';

const FAKE = { id: 'fake-member', label: '假成员（M5）' };

type TestWindow = Window & {
  fengApp: Window['fengApp'] & {
    groupsCommand(payload: Record<string, unknown>): Promise<unknown>;
  };
};

async function groups(page: Page, payload: Record<string, unknown>): Promise<void> {
  await page.evaluate(async (body) => {
    await (window as unknown as TestWindow).fengApp.groupsCommand(body);
  }, payload);
}

async function say(page: Page, words: string): Promise<void> {
  const composer = page.getByRole('textbox', { name: '消息输入框' });
  await composer.fill(words);
  await composer.press('Enter');
  await expect(composer).toHaveValue('');
}

/** S19a2 执行条：模式中文、短思考不出行、计划没做、对话头三段详略开关。 */
test('S19a2 执行条文案与详略开关', async () => {
  test.setTimeout(120000);
  const { electronApp, page } = await launchApp();
  try {
    await expect(page.locator('.statusbar[data-connection="已连接"]')).toBeVisible();
    await groups(page, { op: 'createGroup', id: 'g-s19a2', name: 'S19a2', members: [FAKE] });
    // createGroup 不切当前群，不切就落进「主对话」，看的不是假成员那条执行条
    await groups(page, { op: 'switchGroup', groupId: 'g-s19a2' });
    await say(page, 'm6-kinds compact');
    const work = page.locator('[data-kind="work"]').first();
    await expect(work.locator('.work-toggle')).toBeVisible({ timeout: 15000 });

    await expect(page.getByText('工作模式：普通')).toBeVisible();
    await expect(page.getByText('工作模式：normal')).toHaveCount(0);
    await expect(page.getByText(/已思考 0 秒/)).toHaveCount(0);

    const switcher = page.getByRole('group', { name: '成员干活的步骤怎么显示' });
    await expect(switcher).toBeVisible();
    await switcher.getByRole('button', { name: '出错展开', exact: true }).click();
    await expect(switcher.getByRole('button', { name: '出错展开', exact: true })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    await expect(work.locator('.work-detail')).toHaveCount(0);

    await switcher.getByRole('button', { name: '展开', exact: true }).click();
    await expect(switcher.getByRole('button', { name: '展开', exact: true })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    await expect(work.locator('.work-detail')).toBeVisible();
    await expect(work.locator('.plan-state').first()).toHaveText('没做');
    // 做完收成一行「跑了 N 步，没动文件 · 用时」（走查第 66 条）；m6-kinds 剧本没动文件
    await expect(work.locator('.work-summary')).toContainText(/跑了 \d+ 步，没动文件 · /);
    await expect(work.locator('.work-summary')).not.toContainText('动了');

    await switcher.getByRole('button', { name: '收起', exact: true }).click();
    await expect(switcher.getByRole('button', { name: '收起', exact: true })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    await expect(work.locator('.work-detail')).toHaveCount(0);
  } finally {
    await electronApp.close();
  }
});
