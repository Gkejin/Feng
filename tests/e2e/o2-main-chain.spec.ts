// 覆盖：apps/ui/src/components/status
import { join } from 'node:path';
import { expect, test, type Locator, type Page } from '@playwright/test';
import { launchApp, prepareShot, capturing, shotOutputDir } from './helpers/appWindow';
import { groups, say } from './helpers/chat';

/**
 * O2 主链路：在界面里建群、跟假成员说话、看执行条、批或拒危险动作，全程只用 M5 假成员，
 * 不启动真的 Claude Code、Codex。CAPTURE_UI_SHOTS 点到 O2（或「第一期」）时把关键几屏存进用例输出目录给人看（不是门禁，
 * 门禁基线在 visual.spec.ts）。
 */

const FAKE = { id: 'fake-member', label: '假成员（M5）' };
const DELETE_TITLE = '删除旧的构建目录 build';
const REASON = '先别删，build 里还有要留的东西';

async function shot(page: Page, name: string, width: number): Promise<void> {
  if (!capturing('O2')) {
    return;
  }
  const dir = shotOutputDir();
  await page.mouse.move(-1, -1);
  await page.screenshot({
    path: join(dir, `${name}-浅色-${width}.png`),
    animations: 'disabled',
    caret: 'hide',
  });
}

async function box(locator: Locator): Promise<{ right: number; middle: number }> {
  const rect = await locator.boundingBox();
  if (rect === null) {
    throw new Error('元素不在屏上');
  }
  return { right: rect.x + rect.width, middle: rect.y + rect.height / 2 };
}

/** 已结束那组默认收起：展开才看得到批过、拒过的记录。 */
async function openFinished(page: Page): Promise<Locator> {
  const finished = page.getByRole('region', { name: '已结束', exact: true });
  const fold = finished.locator('button.tc-fold');
  if ((await fold.getAttribute('aria-expanded')) !== 'true') {
    await fold.click();
  }
  return finished;
}

/** 中宽时右栏收成抽屉：从右缘的入口条打开；宽屏右栏常驻，不用开。 */
async function openBoard(page: Page, width: number): Promise<void> {
  if (width >= 1280) {
    return;
  }
  await page.getByRole('button', { name: /^等你处理，\d+ 件$/ }).click();
  await expect(page.locator('.app')).toHaveAttribute('data-drawer', 'open');
}

async function closeBoard(page: Page, width: number): Promise<void> {
  if (width >= 1280) {
    return;
  }
  await page.keyboard.press('Escape');
  await expect(page.locator('.app')).toHaveAttribute('data-drawer', 'closed');
}

for (const width of [1280, 1024]) {
  test(`O2 主链路 ${width}：建群、边回边显示、批准、带理由拒绝、七类事件`, async () => {
    test.setTimeout(180_000);
    const { electronApp, page } = await launchApp();
    try {
      await expect(page.locator('.statusbar[data-connection="已连接"]')).toBeVisible();
      await prepareShot({ electronApp, page, theme: 'light', width });
      await expect(page.locator('.app')).toHaveAttribute(
        'data-layout',
        width >= 1280 ? 'wide' : 'medium',
      );
      const status = page.locator('.titlebar-status');

      // 第一次打开就有「主对话」：直接能打字。
      await expect(page.getByRole('heading', { name: '主对话', level: 2 })).toBeVisible();
      await expect(page.getByRole('textbox', { name: '消息输入框' })).toBeVisible();
      await shot(page, '主对话', width);

      await page.getByRole('button', { name: '新建', exact: true }).click();
      const dialog = page.getByRole('dialog', { name: '新建帮手小组' });
      await dialog.getByLabel('小组名称').fill('文档站重构');
      await dialog.getByRole('checkbox', { name: FAKE.label, exact: true }).check();
      await dialog.getByRole('button', { name: '新建小组' }).click();
      await expect(dialog).toBeHidden();
      await expect(page.getByRole('heading', { name: '文档站重构', level: 2 })).toBeVisible();
      await expect(page.getByText('这个帮手小组还没有消息')).toBeVisible();
      await shot(page, '空群', width);

      // 危险动作先停下：前半句已经在时间线上，成员还停着等批准——回复是边生成边显示的。
      await say(page, 'o2-danger 把旧的构建目录清掉');
      const first = page.locator('[data-entry="turn"]').filter({ hasText: '我先清掉旧的构建目录' });
      await expect(first).toBeVisible();
      await expect(status).toContainText('1 个成员在回话');
      const slip = first.locator('section.slip[data-approval-id]');
      await expect(slip).toContainText('rm -rf build');
      const allow = slip.getByRole('button', { name: '允许删除' });
      const refuse = slip.getByRole('button', { name: '不允许', exact: true });
      const reason = slip.getByRole('textbox', { name: '不允许的理由' });
      await expect(allow).not.toBeFocused();
      expect(Math.abs((await box(reason)).middle - (await box(refuse)).middle)).toBeLessThanOrEqual(
        1,
      );
      const work = first.locator('[data-kind="work"]');
      expect(Math.abs((await box(work)).right - (await box(slip)).right)).toBeLessThanOrEqual(1);
      await shot(page, '审批卡', width);

      // 右栏队列读后端真实事件；点一条跳到签条，焦点落在「不允许」上。
      await openBoard(page, width);
      const queue = page.getByRole('region', { name: '等你处理', exact: true });
      const queued = queue.locator('li.tc-item button.tc-row').filter({ hasText: DELETE_TITLE });
      await expect(queued).toBeVisible();
      await shot(page, '审批队列', width);
      await queued.click();
      await expect(refuse).toBeFocused();
      await expect(page.locator('.app')).toHaveAttribute('data-drawer', 'closed');

      await allow.click();
      await expect(slip).toContainText('删了就找不回来');
      await slip.getByRole('button', { name: '删除', exact: true }).click();
      await expect(first).toContainText('已经删掉，接着往下做。');
      await expect(first.locator('section.slip')).toHaveCount(0);
      await expect(status).not.toContainText('待批准');
      await expect(status).not.toContainText('在回话');
      await openBoard(page, width);
      await expect(await openFinished(page)).toContainText(`已批准：${DELETE_TITLE}`);
      await closeBoard(page, width);

      // 执行条三层：展开看每一步，原始证据默认收起，点开才出来。
      await first.locator('.work-toggle').click();
      const step = first.locator('[data-kind="tool_call"]');
      await expect(step).toContainText('成功');
      await expect(first.locator('[data-kind="evidence"]')).toHaveCount(0);
      await step.locator('.step-head').click();
      const evidence = first.locator('[data-kind="evidence"]');
      await expect(evidence).toContainText('rm -rf build');
      await expect(evidence).toContainText('removed build');
      await shot(page, '执行条展开', width);

      // 再来一次，这回写理由、在理由框里回车拒绝：理由作为下一句发回成员。
      await say(page, 'o2-danger 再清一次');
      const second = page.locator('section.slip[data-approval-id]');
      await expect(second).toBeVisible();
      const secondReason = second.getByRole('textbox', { name: '不允许的理由' });
      await secondReason.fill(REASON);
      await secondReason.press('Enter');
      await expect(page.locator('section.slip')).toHaveCount(0);
      await expect(
        page.getByRole('log', { name: '对话消息' }).getByText('你没批准，我没删。'),
      ).toBeVisible();
      const because = page.locator('[data-entry="user"]').filter({ hasText: REASON });
      await expect(because).toContainText(`没批准「${DELETE_TITLE}」的理由`);
      await expect(
        page
          .locator('[data-entry="turn"]')
          .filter({ hasText: `我没有批准「${DELETE_TITLE}」。理由：${REASON}` }),
      ).toBeVisible();
      await openBoard(page, width);
      await expect(await openFinished(page)).toContainText(`已拒绝：${DELETE_TITLE}`);
      await closeBoard(page, width);

      // 七类事件各一张卡：回复、思考、配置、压缩、用量直接看得见，工具调用和计划在执行条里。
      await say(page, 'm6-kinds compact');
      const kinds = page.locator('[data-entry="turn"]').filter({ hasText: '：m6-kinds compact' });
      await expect(kinds).toBeVisible();
      await expect(status).not.toContainText('在回话');
      for (const kind of ['message', 'config', 'compaction']) {
        await expect(kinds.locator(`[data-kind="${kind}"]`).first()).toBeVisible();
      }
      // 上下文远没满：用量那行不出现，快满了才提醒开新对话
      await expect(kinds.locator('[data-kind="usage"]')).toHaveCount(0);
      // 不到 1 秒的思考不占一行。
      await expect(kinds.locator('[data-kind="thought"]')).toHaveCount(0);
      await kinds.locator('.work-toggle').click();
      await expect(kinds.locator('[data-kind="tool_call"]')).toBeVisible();
      await expect(kinds.locator('[data-kind="plan"]')).toContainText('整理七类事件');
      // 贴着底时展开最后一条执行条，视图跟着往下走，展开的内容露出来。
      await expect(kinds.locator('[data-kind="tool_call"]')).toBeInViewport();
      await shot(page, '对话中', width);
    } finally {
      await electronApp.close();
    }
  });
}

test('O2 长对话：只画看得见的几行，往上翻按游标补，两个群按最近动静排、来回切', async () => {
  test.setTimeout(180_000);
  const { electronApp, page } = await launchApp();
  try {
    await expect(page.locator('.statusbar[data-connection="已连接"]')).toBeVisible();
    await prepareShot({ electronApp, page, theme: 'light', width: 1280 });

    const start = Date.now() - 2 * 60 * 60_000;
    await groups(page, {
      op: 'createGroup',
      id: 'g-quiet',
      name: '安静的群',
      members: [FAKE],
      createdAt: start,
    });
    await groups(page, {
      op: 'createGroup',
      id: 'g-long',
      name: '长对话',
      members: [FAKE],
      createdAt: start + 1000,
    });
    await groups(page, {
      op: 'createSession',
      id: 's-long',
      groupId: 'g-long',
      appTitle: '八十句的长对话',
      createdAt: start + 2000,
    });
    for (let index = 0; index < 80; index += 1) {
      const mine = index % 2 === 0;
      await groups(page, {
        op: 'message',
        id: `long-${index}`,
        sessionId: 's-long',
        groupId: 'g-long',
        memberId: mine ? 'user' : FAKE.id,
        role: mine ? 'user' : 'message',
        text: mine ? `第 ${index} 句：你说的` : `第 ${index} 句：成员回的`,
        at: start + 60_000 * (index + 1),
        seq: index + 1,
      });
    }
    await groups(page, { op: 'switchGroup', groupId: 'g-long' });
    // 界面看着 80 条一条条进来时已经都收下了；重新打开页面，才是「带着历史打开」：先只拿最近 30 条。
    await page.reload();
    await expect(page.locator('.statusbar[data-connection="已连接"]')).toBeVisible();

    const flow = page.getByRole('log', { name: '对话消息' });
    await expect(page.getByRole('heading', { name: '长对话', level: 2 })).toBeVisible();
    await expect(flow.getByText('第 79 句：成员回的')).toBeInViewport();
    await expect(flow.getByText('往上翻，看更早的消息')).toBeVisible();
    // 最近 30 条先到，只画看得见的几行。
    expect(await flow.locator('.flow-row').count()).toBeLessThan(30);

    // 翻到顶：按游标再要 30 条，眼前那一行（第 50 句）不跳走。
    const firstHeight = await flow.evaluate((element) => element.scrollHeight);
    await flow.evaluate((element) => {
      element.scrollTop = 0;
    });
    await expect
      .poll(() => flow.evaluate((element) => element.scrollHeight))
      .toBeGreaterThan(firstHeight * 1.5);
    await expect(flow.getByText('第 50 句：你说的')).toBeInViewport();

    // 再翻到顶：剩下 20 条补齐，没有更早的了。
    await flow.evaluate((element) => {
      element.scrollTop = 0;
    });
    await expect(flow.getByText('往上翻，看更早的消息')).toHaveCount(0);
    await expect(flow.getByText('第 20 句：你说的')).toBeInViewport();
    await flow.evaluate((element) => {
      element.scrollTop = 0;
    });
    await expect(flow.getByText('第 0 句：你说的')).toBeInViewport();
    // 80 条都在时间线里，画出来的仍只是眼前几行。
    expect(await flow.locator('.flow-row').count()).toBeLessThan(40);

    // 群按最近动静排：长对话最近有消息，排在安静的群上面；在安静的群说一句，它就到顶上。
    // 左栏还有第一次打开自动建的「主对话」，这里只认这两个目标群的先后。
    const list = page.getByRole('list', { name: '帮手小组列表' });
    const twoGroups = async (): Promise<string[]> =>
      (await list.locator('.group-name').allInnerTexts())
        .map((name) => name.trim())
        .filter((name) => name === '长对话' || name === '安静的群');
    await expect.poll(twoGroups).toEqual(['长对话', '安静的群']);
    await list.getByRole('button', { name: /^安静的群/ }).click();
    await expect(page.getByRole('heading', { name: '安静的群', level: 2 })).toBeVisible();
    await expect(page.getByText('这个帮手小组还没有消息')).toBeVisible();
    await say(page, '你好');
    await expect(flow.getByText('收到第 1 轮：你好')).toBeVisible();
    await expect.poll(twoGroups).toEqual(['安静的群', '长对话']);
    await shot(page, '两个群', 1280);

    // 来回切：两个群的数据互不影响。
    await list.getByRole('button', { name: /^长对话/ }).click();
    await expect(page.getByRole('heading', { name: '长对话', level: 2 })).toBeVisible();
    await expect(flow.getByText('第 79 句：成员回的')).toBeInViewport();
    await list.getByRole('button', { name: /^安静的群/ }).click();
    await expect(flow.getByText('收到第 1 轮：你好')).toBeVisible();
    await expect(flow.getByText('第 79 句：成员回的')).toHaveCount(0);
  } finally {
    await electronApp.close();
  }
});
