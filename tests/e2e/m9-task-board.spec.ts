// 覆盖：plugins/dispatch plugins/task-board
import { expect, test, type Locator, type Page } from '@playwright/test';
import { launchApp, openTaskCenter, reviewShots, setWindowWidth } from './helpers/appWindow';

type TestWindow = Window & {
  fengApp: Window['fengApp'] & {
    approvalCommand(payload: Record<string, unknown>): Promise<unknown>;
    groupsCommand(payload: Record<string, unknown>): Promise<unknown>;
    acpCommand(payload: { op: string; payload?: Record<string, unknown> }): Promise<unknown>;
  };
};

async function injectBoard(page: Page, state: Record<string, unknown>): Promise<void> {
  await page.evaluate((detail) => {
    window.dispatchEvent(new CustomEvent('task-board-test-state', { detail }));
  }, state);
}

async function approval(page: Page, payload: Record<string, unknown>): Promise<void> {
  await page.evaluate(async (body) => {
    await (window as unknown as TestWindow).fengApp.approvalCommand(body);
  }, payload);
}

const card = {
  category: 'delete',
  title: '清掉旧构建目录',
  command: 'del C:\\work\\copy\\build',
  paths: ['C:\\work\\copy\\build'],
  workCopy: 'C:\\work\\copy',
  reversible: false,
  why: '清掉旧构建目录',
  ifNot: '不删会占空间',
  alternative: '先移到回收站',
};

/** 任务中心的一件：字段名照 task-board 解析那套，没写的按排队中的新件算。 */
function centerTask(
  id: string,
  title: string,
  extra: Record<string, unknown> = {},
): Record<string, unknown> {
  const now = Date.now();
  return { id, title, status: 'open', createdAt: now - 600_000, updatedAt: now - 60_000, ...extra };
}

test('S27 任务中心六组接真实状态', async () => {
  const { electronApp, page } = await launchApp();
  try {
    await expect(page.locator('.statusbar[data-connection="已连接"]')).toBeVisible();
    // 窗口 1440 起三栏并排：1280 时页面不到 1280，右栏收成抽屉，右栏里的东西点不到。
    await setWindowWidth(electronApp, 1440);
    const region = await openTaskCenter(page);
    await expect(region).toContainText('还没有任务');
    await reviewShots({
      electronApp,
      page,
      screen: 'S27',
      subject: 'S27-空',
      arrange: async () => {
        await openTaskCenter(page);
        await page.mouse.move(-1, -1);
      },
    });
    await page.evaluate(async () => {
      const api = (window as unknown as TestWindow).fengApp;
      // 两个群都带成员：不然时间线里那几句的发言人写成「已移走的成员」
      const members = [{ id: 'fake-member', label: '假成员（M5）' }];
      await api.groupsCommand({ op: 'createGroup', id: 'g-1', name: '任务中心目标群', members });
      await api.groupsCommand({ op: 'createGroup', id: 'g-current', name: '当前群', members });
      await api.groupsCommand({ op: 'createSession', id: 's-run-1', groupId: 'g-1' });
      await api.groupsCommand({
        op: 'message',
        id: 's27-jump-message',
        sessionId: 's-run-1',
        memberId: 'fake-member',
        role: 'message',
        text: '任务中心目标对话的最后一轮',
        at: Date.now() - 1000,
      });
      await api.groupsCommand({ op: 'createSession', id: 's-current', groupId: 'g-current' });
      await api.groupsCommand({
        op: 'message',
        id: 's27-current-message',
        sessionId: 's-current',
        memberId: 'fake-member',
        role: 'message',
        text: '点击前的当前对话',
        at: Date.now(),
      });
      await api.groupsCommand({ op: 'switchGroup', groupId: 'g-current' });
    });
    await approval(page, {
      op: 'enqueue',
      sessionId: 's27-approval',
      taskId: 't-approval',
      approvalId: 'ap-s27',
      memberId: 'fake-member',
      ...card,
    });
    const now = Date.now();
    const boardState = {
      center: {
        tasks: [
          centerTask('run-1', '改三处内链', {
            status: 'claimed',
            claim: { memberId: 'fake-member', sessionId: 's-run-1', claimedAt: now - 134_000 },
            progress: { text: '改到第二处', at: now - 60_000 },
            steps: ['改第一处', '改第二处', '改第三处'],
          }),
          // 任务中心不自动派（12-14 起）：点名派过的那件写「等空位」，没派过的写「等主会话或你派」。
          centerTask('queue-1', '补文档', { dispatchRequested: true }),
          centerTask('queue-2', '修侧栏'),
          centerTask('stuck-1', '选改法', {
            status: 'stuck',
            stuckReason: '端口被占',
            updatedAt: now - 120_000,
          }),
          centerTask('user-1', '等本人：看下这版', {
            taskType: '等本人',
            goal: '看一眼这版行不行',
            steps: ['看一遍', '说一句'],
          }),
          centerTask('review-1', '跑测试', {
            status: 'submitted',
            submission: { summary: '测试都过了', at: now - 60_000 },
          }),
          centerTask('done-1', '已完成一', {
            status: 'accepted',
            merge: { status: 'merged' },
            finishedAt: now - 3_600_000,
          }),
          centerTask('done-2', '已完成二', {
            status: 'accepted',
            merge: { status: 'merged' },
            finishedAt: now - 3_000_000,
          }),
          centerTask('done-3', '已完成三', {
            status: 'accepted',
            merge: { status: 'merged' },
            finishedAt: now - 2_400_000,
          }),
          centerTask('done-4', '已完成四', {
            status: 'accepted',
            merge: { status: 'merged' },
            finishedAt: now - 1_800_000,
          }),
        ],
        events: [],
      },
      decisions: [
        {
          id: 'd-1',
          taskId: 'stuck-1',
          question: '用哪种改法？',
          status: 'open',
          createdAt: now - 120_000,
        },
      ],
    };
    await injectBoard(page, boardState);

    const group = (name: string): Locator =>
      region.locator(`section.tc-section[aria-label="${name}"]`);

    // 等你处理：审批、决策、要本人出面的件合成一组
    const waiting = group('等你处理');
    await expect(waiting.locator('.tc-head-name')).toHaveText('等你处理');
    await expect(waiting.locator('.tc-head .tc-count')).toHaveText('3');
    await expect(waiting).toContainText('清掉旧构建目录');
    await expect(waiting).toContainText('等你定：用哪种改法？');
    await expect(waiting).toContainText('看下这版');

    // 卡住
    const stuck = group('卡住');
    await expect(stuck.locator('.tc-head .tc-count')).toHaveText('1');
    await expect(stuck).toContainText('选改法');
    await expect(stuck).toContainText('端口被占');

    // 进行中：一个成员一条泳道，写做了多久和成员报的进展
    const running = group('进行中');
    await expect(running.locator('.tc-head .tc-count')).toHaveText('1');
    await expect(running.locator('.tc-lane')).toHaveCount(1);
    const lane = running.locator('.tc-lane');
    await expect(lane).toContainText('改三处内链');
    await expect(lane.locator('.tc-row-meta')).toContainText('做了 2 分钟');
    await expect(lane.locator('.tc-row-meta')).toContainText('改到第二处');

    // 排队中：写为什么还没开工，卡住的那件不混进来
    const queued = group('排队中');
    await expect(queued.locator('.tc-head .tc-count')).toHaveText('2');
    await expect(queued).toContainText('补文档');
    await expect(queued).toContainText('修侧栏');
    await expect(
      queued.locator('.tc-row', { hasText: '补文档' }).locator('.tc-row-meta'),
    ).toContainText('等空位');
    await expect(
      queued.locator('.tc-row', { hasText: '修侧栏' }).locator('.tc-row-meta'),
    ).toContainText('等主会话或你派');
    await expect(queued).not.toContainText('选改法');

    // 拍审查截图前把状态再灌一次：整页被关过再开是重新挂上的，组和展开状态都会丢
    const showBoard = async (): Promise<void> => {
      await openTaskCenter(page);
      await injectBoard(page, boardState);
      await expect(region).toContainText('改三处内链');
      await page.mouse.move(-1, -1);
    };
    await reviewShots({
      electronApp,
      page,
      screen: 'S27',
      subject: 'S27-六组',
      arrange: showBoard,
    });
    // 出错：存档读不出来、主会话不在，提示行用警告色写原因
    await reviewShots({
      electronApp,
      page,
      screen: 'S27',
      subject: 'S27-出错',
      arrange: async () => {
        await openTaskCenter(page);
        await injectBoard(page, {
          ...boardState,
          center: {
            ...boardState.center,
            schedulerAway: true,
            storeProblem: '任务存档读不出来，先不接改动：第 3 行坏了',
          },
        });
        await expect(region).toContainText('任务存档读不出来');
        await page.mouse.move(-1, -1);
      },
    });
    await injectBoard(page, boardState);

    // 待验收、已结束默认收着，点组头才露出来
    const review = group('待验收');
    await expect(review.locator('.fold-label')).toHaveText('待验收');
    await expect(review.locator('.tc-head .fold-count')).toHaveText('· 1 件');
    await expect(review.locator('.tc-item')).toHaveCount(0);
    await review.locator('button.tc-fold').click();
    await expect(review.locator('button.tc-fold')).toHaveAttribute('aria-expanded', 'true');
    await expect(review.locator('.tc-item')).toHaveCount(1);
    await expect(review).toContainText('跑测试');
    await expect(review.locator('.tc-row-meta')).toContainText('交回');

    const finished = group('已结束');
    await expect(finished.locator('.tc-head .fold-count')).toHaveText('· 4 件');
    await expect(finished.locator('.tc-item')).toHaveCount(0);
    await finished.locator('button.tc-fold').click();
    await expect(finished.locator('.tc-item')).toHaveCount(4);
    await expect(finished).toContainText('已完成一');

    // 点开一件：先说现在怎样，再给能做的事，步骤和改动收在「详细要求和改动」里
    const row = running.locator('li.tc-item[data-task-id="run-1"] button.tc-row');
    await row.click();
    await expect(row).toHaveAttribute('aria-expanded', 'true');
    const detail = running.locator('li.tc-item[data-task-id="run-1"] .tc-detail');
    await expect(detail.locator('.tc-lead')).toContainText('改到第二处');
    await expect(detail.locator('details.tc-extra > summary')).toHaveText('详细要求和改动');
    await expect(detail.getByRole('button', { name: '去对话看' })).toBeVisible();

    // 左栏没有小组这一层：对话项只显示标题（U21c），两条对话都还叫「新对话」，按对话 id 认现在开着的是哪条
    await expect(page.locator('[data-session-id="s-current"] .session-item')).toHaveAttribute(
      'aria-current',
      'true',
    );
    await expect(page.locator('[data-entry="turn"]')).not.toContainText(
      '任务中心目标对话的最后一轮',
    );
    await detail.getByRole('button', { name: '去对话看' }).click();
    await expect(page.locator('[data-session-id="s-run-1"] .session-item')).toHaveAttribute(
      'aria-current',
      'true',
    );
    await expect(page.locator('[data-entry="turn"]')).toContainText('任务中心目标对话的最后一轮');
  } finally {
    await electronApp.close();
  }
});

test('S27b 和成员聊着天时，任务中心进行中不把这条回话算成一件', async () => {
  const { electronApp, page } = await launchApp();
  try {
    await expect(page.locator('.statusbar[data-connection="已连接"]')).toBeVisible();
    await setWindowWidth(electronApp, 1440);
    // 主对话里放一位假成员，用要批准的那句让它卡在这一轮上：这期间工作区就记着它在回话。
    await page.evaluate(async () => {
      const api = (window as unknown as TestWindow).fengApp;
      const members = [{ id: 'fake-member', label: '假成员（M5）' }];
      await api.groupsCommand({ op: 'createGroup', id: 'g-chat', name: '聊天群', members });
      await api.groupsCommand({ op: 'createSession', id: 's-chat', groupId: 'g-chat' });
      await api.groupsCommand({ op: 'switchGroup', groupId: 'g-chat' });
      await api.acpCommand({
        op: 'start',
        payload: { memberId: 'fake-member', sessionId: 's-chat~fake-member' },
      });
      await api.groupsCommand({
        op: 'send',
        sessionId: 's-chat',
        memberIds: ['fake-member'],
        text: 'o2-danger 把旧的构建目录清掉',
      });
    });
    // 它确实还在这一轮里：左栏这条会话写着等你批准（或在回话），聊天面板副行写着「1 个在回话」。
    // 旧版正是拿这条工作区状态往进行中里拼一行「在回话」，这里先确认它真在。
    await expect(page.locator('[data-session-id="s-chat"] .session-item')).toContainText(
      /等你批准|在回话/u,
    );
    await expect(page.locator('.sheet-meta .meta-status')).toHaveText('1 个在回话');
    // 先开页再灌状态：页一打开会向后端要一次真状态，晚灌的才不被盖掉。
    await openTaskCenter(page);

    const now = Date.now();
    await injectBoard(page, {
      center: {
        tasks: [
          centerTask('run-1', '改三处内链', {
            status: 'claimed',
            claim: { memberId: 'fake-member', sessionId: 's-run-1', claimedAt: now - 134_000 },
          }),
        ],
        events: [],
      },
      decisions: [],
    });

    const region = await openTaskCenter(page);
    const running = region.locator('section.tc-section[aria-label="进行中"]');
    await expect(running).toContainText('改三处内链');
    // 进行中只算任务中心的件：一件就是一件，聊天那条不算，也不出现「在回话」行。
    await expect(running.locator('.tc-head .tc-count')).toHaveText('1');
    await expect(running.locator('li.tc-item')).toHaveCount(1);
    await expect(running).not.toContainText('在回话');
    await expect(region).not.toContainText('在回话');
  } finally {
    await electronApp.close();
  }
});
