// 覆盖：plugins/approvals apps/ui/src/components/status
import { expect, test, type Locator, type Page } from '@playwright/test';
import { launchApp, openTaskCenter, prepareShot } from './helpers/appWindow';
import { approvals, say } from './helpers/chat';

/**
 * O3 主链路收口：成员问你一个问题要你答、成员进程半路退出、规则自动放行、重启后群和对话还在。
 * 全程只用 M5 假成员，不启动真的 Claude Code、Codex。
 */

const FAKE = { id: 'fake-member', label: '假成员（M5）' };

/** 左栏「帮手小组」里第一次打开自动建好的那项。 */
function mainChatItem(page: Page) {
  return page
    .getByRole('list', { name: '帮手小组列表' })
    .locator('.group-item')
    .filter({ hasText: '主对话' });
}

/**
 * 等界面就绪。firstOpen 为真（默认）时顺带守第一次打开的样子：
 * 左栏有自动建的「主对话」，中栏是它的空态（6 条示例），不再出「还没有帮手小组」。
 * 同一个数据目录再开时当前群已经不是主对话，那时传 false。
 */
async function ready(
  page: Page,
  electronApp: Parameters<typeof prepareShot>[0]['electronApp'],
  firstOpen = true,
) {
  await expect(page.locator('.statusbar[data-connection="已连接"]')).toBeVisible();
  await prepareShot({ electronApp, page, theme: 'light', width: 1280 });
  await expect(mainChatItem(page)).toBeVisible();
  if (firstOpen) {
    await expect(page.getByRole('heading', { name: '还没有帮手小组' })).toHaveCount(0);
    await expect(page.locator('.first-chat-example')).toHaveCount(6);
  }
}

/** 「等你处理」「已结束」收进了任务中心整页：打开整页，返回「等你处理」那一组。 */
async function waitingRegion(page: Page): Promise<Locator> {
  await openTaskCenter(page);
  return page.getByRole('region', { name: '等你处理', exact: true });
}

/** 已结束那组默认收起：打开任务中心、展开这组，批过、拒过、失效、自动放行的记录都在这里。 */
async function finishedRegion(page: Page): Promise<Locator> {
  await openTaskCenter(page);
  const finished = page.getByRole('region', { name: '已结束', exact: true });
  const fold = finished.locator('button.tc-fold');
  if ((await fold.getAttribute('aria-expanded')) !== 'true') await fold.click();
  return finished;
}

/** 从任务中心回到对话。 */
async function backToChat(page: Page): Promise<void> {
  await page.getByTestId('plugin-page-back').click();
  await expect(page.getByRole('region', { name: '任务中心' })).toHaveCount(0);
}

async function newGroup(page: Page, name: string): Promise<void> {
  // 第一次打开已经有「主对话」，新建小组走左栏分区标题「帮手小组」右侧的「新建」。
  await page
    .locator('.side-sec')
    .filter({ hasText: '帮手小组' })
    .getByRole('button', { name: '新建' })
    .click();
  const dialog = page.getByRole('dialog', { name: '新建帮手小组' });
  await dialog.getByLabel('小组名称').fill(name);
  await dialog.getByRole('checkbox', { name: FAKE.label, exact: true }).check();
  await dialog.getByRole('button', { name: '新建小组' }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByRole('heading', { name, level: 2 })).toBeVisible();
}

test('O3 成员问你：不替你答，签条顶上写「需要您的输入」、按钮说「同意」「不同意」；点同意后成员接着说完', async () => {
  test.setTimeout(150_000);
  const { electronApp, page } = await launchApp();
  try {
    await ready(page, electronApp);
    await newGroup(page, '问答');
    await say(page, 'o3-ask 跑一下');
    const slip = page.locator('section.slip[data-approval-id]');
    await expect(slip.locator('.slip-head')).toContainText('需要您的输入');
    await expect(slip).toContainText('要不要接着跑全部测试？');
    await expect(slip.getByRole('textbox', { name: '不同意的理由' })).toBeVisible();
    await expect(await waitingRegion(page)).toContainText('问你');
    await backToChat(page);

    await slip.getByRole('button', { name: '同意', exact: true }).click();
    await expect(page.locator('section.slip')).toHaveCount(0);
    const turn = page.locator('[data-entry="turn"]').filter({ hasText: '好，接着跑全部测试。' });
    await expect(turn).toBeVisible();
    await turn.locator('.work-toggle').click();
    await expect(turn.locator('[data-kind="tool_call"]')).toContainText('你同意了');
    await expect(await finishedRegion(page)).toContainText('已批准：要不要接着跑全部测试？');
  } finally {
    await electronApp.close();
  }
});

test('O3 成员进程半路退出：挂着的审批卡标成「已失效」，移出等你处理', async () => {
  test.setTimeout(150_000);
  const { electronApp, page } = await launchApp();
  try {
    await ready(page, electronApp);
    await newGroup(page, '退出');
    await say(page, 'o3-exit 清一下临时目录');
    const slip = page.locator('section.slip[data-approval-id]');
    await expect(slip).toContainText('rm -rf tmp');

    // 假成员报完待批的删除，3 秒后自己退出进程；签条留在原处写「已失效」。
    await expect(slip).toContainText('已失效', { timeout: 20_000 });
    await expect(await waitingRegion(page)).toContainText('没有要你处理的事');
    await expect(await finishedRegion(page)).toContainText('已失效：删除临时目录 tmp');
    await backToChat(page);
    const turn = page.locator('[data-entry="turn"]').filter({ hasText: '：o3-exit' });
    await turn.locator('.work-toggle').click();
    await expect(turn.locator('[data-kind="tool_call"]')).toContainText('已失效');
  } finally {
    await electronApp.close();
  }
});

test('O3 规则自动放行的也进「已结束」', async () => {
  const { electronApp, page } = await launchApp();
  try {
    await ready(page, electronApp);
    await approvals(page, {
      op: 'enqueue',
      sessionId: 'o3-auto~fake-member',
      card: {
        approvalId: 'o3-auto-read',
        taskId: 'o3-auto',
        command: 'cat README.md',
        paths: ['C:\\work\\copy\\README.md'],
        workCopy: 'C:\\work\\copy',
        reversible: true,
        readOnly: true,
        clearScope: true,
        why: '假成员要读取文件：README.md',
        ifNot: '不批准就不读。',
        alternative: '先不批准，在理由里写下想要的做法。',
        category: 'acp-read',
        memberId: FAKE.id,
        title: '读 README.md',
        toolCallId: 'call-read',
        toolKind: 'read',
        merge: false,
      },
    });
    await expect(await finishedRegion(page)).toContainText('自动放行：读 README.md');
    await expect(page.getByRole('region', { name: '等你处理', exact: true })).toContainText(
      '没有要你处理的事',
    );
  } finally {
    await electronApp.close();
  }
});

test('O3 重启不丢：同一个数据目录再开，群和对话都还在', async () => {
  test.setTimeout(120_000);
  const first = await launchApp();
  const dataDir = first.dataDir ?? '';
  expect(dataDir).not.toBe('');
  try {
    await ready(first.page, first.electronApp);
    await newGroup(first.page, '重启也在');
    await say(first.page, '记住这句');
    await expect(
      first.page.locator('[data-entry="turn"]').filter({ hasText: '：记住这句' }),
    ).toBeVisible();
    await expect(first.page.locator('.titlebar-status')).not.toContainText('在回话');
  } finally {
    await first.electronApp.close();
  }

  const second = await launchApp({
    useTempDataDir: false,
    env: { FENG_DATA_DIR: dataDir },
  });
  try {
    await ready(second.page, second.electronApp, false);
    await expect(second.page.getByRole('list', { name: '帮手小组列表' })).toContainText('重启也在');
    await expect(second.page.getByRole('heading', { name: '重启也在', level: 2 })).toBeVisible();
    await expect(
      second.page.locator('[data-entry="user"]').filter({ hasText: '记住这句' }),
    ).toBeVisible();
    await expect(
      second.page.locator('[data-entry="turn"]').filter({ hasText: '：记住这句' }),
    ).toBeVisible();
  } finally {
    await second.electronApp.close();
  }
});
