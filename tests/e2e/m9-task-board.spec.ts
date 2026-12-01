// 覆盖：plugins/dispatch plugins/task-board
import { expect, test, type Page } from '@playwright/test';
import { launchApp, reviewShots } from './helpers/appWindow';

type TestWindow = Window & {
  fengApp: Window['fengApp'] & {
    approvalCommand(payload: Record<string, unknown>): Promise<unknown>;
    groupsCommand(payload: Record<string, unknown>): Promise<unknown>;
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

const task = (id: string, title: string, status: string, extra: Record<string, unknown> = {}) => ({
  id,
  title,
  status,
  groupId: 'g-1',
  memberIds: ['fake-member'],
  memberId: 'fake-member',
  sessionIds: ['s-' + id],
  createdAt: Date.now(),
  ...extra,
});

test('S27 任务清单四组接真实状态', async () => {
  const { electronApp, page } = await launchApp();
  try {
    await expect(page.locator('.statusbar[data-connection="已连接"]')).toBeVisible();
    await page.setViewportSize({ width: 1280, height: 800 });
    await expect(page.locator('.board')).toContainText('还没有任务');
    await page.evaluate(async () => {
      const api = (window as unknown as TestWindow).fengApp;
      // 两个群都带成员：不然时间线里那几句的发言人写成「已移走的成员」
      const members = [{ id: 'fake-member', label: '假成员（M5）' }];
      await api.groupsCommand({ op: 'createGroup', id: 'g-1', name: '任务清单目标群', members });
      await api.groupsCommand({ op: 'createGroup', id: 'g-current', name: '当前群', members });
      await api.groupsCommand({ op: 'createSession', id: 's-run-1', groupId: 'g-1' });
      await api.groupsCommand({
        op: 'message',
        id: 's27-jump-message',
        sessionId: 's-run-1',
        memberId: 'fake-member',
        role: 'message',
        text: '任务清单目标对话的最后一轮',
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
    const boardState = {
      tasks: [
        task('run-1', '改三处内链', 'running', {
          groupId: 'g-1',
          sessionIds: ['s-run-1'],
          currentStep: 4,
          totalSteps: 7,
          startedAt: Date.now() - 134000,
        }),
        task('queue-1', '补文档', 'queued'),
        task('queue-2', '修侧栏', 'queued'),
        task('blocked-1', '选改法', 'blocked', { decisionId: 'd-1' }),
        task('fail-1', '跑测试', 'failed', { failureReason: '端口被占' }),
        task('orphan-1', '没人接的活', 'queued', { sessionIds: [] }),
        task('done-1', '已完成一', 'completed', { durationMs: 192000 }),
        task('done-2', '已完成二', 'completed', { durationMs: 1000 }),
        task('done-3', '已完成三', 'completed', { durationMs: 2000 }),
        task('done-4', '已完成四', 'completed', { durationMs: 3000 }),
      ],
      decisions: [{ id: 'd-1', taskId: 'blocked-1', question: '用哪种改法？', status: 'open' }],
    };
    await injectBoard(page, boardState);

    const waiting = page.getByRole('region', { name: '等你处理' });
    await expect(waiting.locator('.board-head')).toContainText('4');
    await expect(waiting).toContainText('清掉旧构建目录');
    await expect(waiting).toContainText('决策：用哪种改法？');
    await expect(waiting).toContainText('没成：端口被占');
    await expect(waiting).toContainText('没派出去：没有可用成员');

    const working = page.getByRole('region', { name: '执行中' });
    await expect(working.locator('.board-head')).toContainText('1');
    await expect(working).toContainText('第 4 步，共 7 步');
    // 1024 宽右栏收进抽屉：拍前打开抽屉；抽屉里任务清单是重新挂上的，再灌一次状态
    const showBoard = async (): Promise<void> => {
      const app = page.locator('.app');
      if (
        (await app.getAttribute('data-layout')) !== 'wide' &&
        (await app.getAttribute('data-drawer')) !== 'open'
      ) {
        await page.locator('.rail').click();
        await expect(app).toHaveAttribute('data-drawer', 'open');
      }
      await injectBoard(page, boardState);
      await expect(page.getByRole('region', { name: '执行中' })).toContainText('第 4 步，共 7 步');
      await page.mouse.move(-1, -1);
    };
    await reviewShots({
      electronApp,
      page,
      screen: 'S27',
      subject: 'S27-四组',
      arrange: showBoard,
    });
    await expect(page.locator('.group-item[aria-current="true"]')).toContainText('当前群');
    // 对话项只显示标题（U21c），两条对话都还叫「新对话」：按对话 id 认现在开着的是哪条
    await expect(page.locator('[data-session-id="s-current"] .session-item')).toHaveAttribute(
      'aria-current',
      'true',
    );
    await expect(page.locator('[data-entry="turn"]')).not.toContainText(
      '任务清单目标对话的最后一轮',
    );
    await working.locator('.board-item').filter({ hasText: '改三处内链' }).click();
    await expect(page.locator('.group-item[aria-current="true"]')).toContainText('任务清单目标群');
    // 对话项只显示标题（U21c），两条对话都还叫「新对话」：按对话 id 认现在开着的是哪条
    await expect(page.locator('[data-session-id="s-run-1"] .session-item')).toHaveAttribute(
      'aria-current',
      'true',
    );
    await expect(page.locator('[data-entry="turn"]')).toContainText('任务清单目标对话的最后一轮');

    const queued = page.getByRole('region', { name: '排队' });
    await expect(queued.locator('.board-head')).toContainText('2');
    await expect(queued).toContainText('等空位');
    await expect(queued).toContainText('前面还有 1 件');
    await expect(queued).not.toContainText('选改法');

    const done = page.getByRole('region', { name: '已完成' });
    await expect(done.locator('.board-head')).toContainText('4');
    await expect(done.locator('.board-item')).toHaveCount(3);
    await done.getByRole('button', { name: '还有 1 件' }).click();
    await expect(done.locator('.board-item')).toHaveCount(4);
  } finally {
    await electronApp.close();
  }
});
