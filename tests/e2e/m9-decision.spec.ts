// 覆盖：plugins/dispatch plugins/task-board
import { expect, test, type Locator, type Page } from '@playwright/test';
import { launchApp, openTaskCenter } from './helpers/appWindow';

const GROUP_ID = 's27c-decision-group';
const SESSION_ID = 's27c-decision-session';

type TestWindow = Window & {
  fengApp: Window['fengApp'] & {
    groupsCommand(payload: Record<string, unknown>): Promise<unknown>;
    dispatchCommand(payload: Record<string, unknown>): Promise<unknown>;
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

const option = (
  id: string,
  label: string,
  files: string[],
  minutes: number,
  reversible: boolean,
  recommended: boolean,
) => ({
  id,
  label,
  files,
  estimateMinutes: minutes,
  reversible,
  confidence: reversible ? 'certain' : 'likely',
  recommended,
});

const options = (prefix: string, labels: readonly [string, string] = ['短版', '彻底改']) => [
  option(`${prefix}-short`, labels[0], ['甲文件', '乙文件'], 3, true, true),
  option(`${prefix}-long`, labels[1], ['甲文件'], 90, false, false),
];

async function seedSession(page: Page): Promise<void> {
  await groups(page, 'createGroup', { id: GROUP_ID, name: 'S27c 决策群' });
  await groups(page, 'createSession', { id: SESSION_ID, groupId: GROUP_ID });
  await groups(page, 'message', {
    id: 's27c-message',
    sessionId: SESSION_ID,
    memberId: 'user',
    role: 'user',
    text: '这事该怎么做？',
    at: 1000,
  });
  await groups(page, 'switchGroup', { groupId: GROUP_ID });
}

async function queueDecision(
  page: Page,
  taskId: string,
  decisionId: string,
  createdAt: number,
  sessionIds: readonly string[],
  labels: readonly [string, string] = ['短版', '彻底改'],
): Promise<void> {
  await dispatch(page, 'queue', {
    taskId,
    title: taskId === 't-old' ? '旧办法' : '选改法',
    groupId: GROUP_ID,
    memberIds: ['fake-member'],
    sessionIds: [...sessionIds],
    text: '请给个做法。',
    createdAt,
  });
  await dispatch(page, 'decision', {
    taskId,
    decisionId,
    question: taskId === 't-old' ? '旧事用哪种改法？' : '用哪种改法？',
    options: options(taskId, labels),
    createdAt,
  });
}

async function chooseAndSubmit(card: Locator, index = 0): Promise<void> {
  await card.locator('.decision-option').nth(index).click();
  await expect(card.locator('input[type="radio"]').nth(index)).toBeChecked();
  await card.getByRole('button', { name: '按这个做' }).click();
}

test('S27b 决策卡默认不预选，真点击与真命令完成决策', async () => {
  const { electronApp, page } = await launchApp();
  try {
    await expect(page.locator('.statusbar[data-connection="已连接"]')).toBeVisible();
    await page.setViewportSize({ width: 1440, height: 800 });
    await seedSession(page);
    // 成员回一句：「定了：」那行要和成员正文左对齐（你说的话 12-14 起靠右成气泡，不再拿它比）。
    await groups(page, 'message', {
      id: 's27b-reply',
      sessionId: SESSION_ID,
      memberId: 'fake-member',
      role: 'member',
      text: '有两种改法，等你定。',
      at: 1500,
    });
    await queueDecision(page, 't-dec', 'd-dec', 2000, [SESSION_ID]);

    const card = page.locator('.flow [data-kind="decision-card"]');
    await expect(card).toContainText('用哪种改法？');
    await expect(card).toContainText('推荐');
    await expect(card.locator('input[type="radio"]')).toHaveCount(2);
    await expect(card.locator('input[type="radio"]').first()).not.toBeChecked();
    // 任务中心是整页、盖在对话上：开页看等你处理，看完回到对话再点卡片。
    const center = await openTaskCenter(page);
    await expect(center.getByRole('region', { name: '等你处理' }).getByText(/提出$/)).toBeVisible();
    await expect(page.getByText('还没有任务')).toHaveCount(0);
    await expect(page.getByRole('region', { name: '已结束' })).toHaveCount(0);
    await page.getByTestId('plugin-page-back').click();
    const rowPadding = await page.locator('.flow .decision-row').evaluate((row) => {
      const style = getComputedStyle(row);
      return { top: parseFloat(style.paddingTop), bottom: parseFloat(style.paddingBottom) };
    });
    expect(rowPadding.top).toBeGreaterThan(0);
    expect(rowPadding.bottom).toBe(rowPadding.top);
    const fallback = await card.locator('.decision-fallback').boundingBox();
    const box = await card.boundingBox();
    expect(fallback !== null && box !== null).toBe(true);
    if (fallback !== null && box !== null) {
      expect(box.x + box.width - (fallback.x + fallback.width)).toBeLessThan(48);
    }

    const irreversible = card.locator('.decision-option').nth(1);
    await irreversible.click();
    await expect(card.locator('input[type="radio"]').nth(1)).toBeChecked();
    await card.locator('input[type="radio"]').nth(1).focus();
    await page.keyboard.press('Enter');
    await expect(card.getByRole('button', { name: '按这个做' })).toBeFocused();
    await expect(page.locator('.flow [data-kind="decision-done"]')).toHaveCount(0);

    await chooseAndSubmit(card, 0);
    await expect(page.locator('.flow [data-kind="decision-done"]')).toContainText(/定了：短版/);
    const messageBox = await page
      .locator('.flow .entry-text')
      .filter({ hasText: '有两种改法，等你定。' })
      .first()
      .boundingBox();
    const doneBox = await page.locator('.flow [data-kind="decision-done"]').boundingBox();
    expect(messageBox !== null && doneBox !== null).toBe(true);
    if (messageBox !== null && doneBox !== null) {
      expect(Math.abs(doneBox.x - messageBox.x)).toBeLessThan(2);
    }
    await openTaskCenter(page);
    await expect(page.getByRole('region', { name: '等你处理' })).not.toContainText(
      '等你定：用哪种改法？',
    );
    await expect(page.getByRole('region', { name: '等你处理' })).toContainText('没有要你处理的事');
    await expect(page.locator('[role="dialog"]')).toHaveCount(0);
  } finally {
    await electronApp.close();
  }
});

test('S27c 一个对话两件任务两张决策：未定逐张出，已定只留最近一条', async () => {
  const { electronApp, page } = await launchApp();
  try {
    await expect(page.locator('.statusbar[data-connection="已连接"]')).toBeVisible();
    await page.setViewportSize({ width: 1440, height: 800 });
    await seedSession(page);
    // 后提出的先入数组，断言必须靠 createdAt 排序，不能靠数组原序。
    await queueDecision(page, 't-new', 'd-new', 3000, [SESSION_ID], ['新事短版', '新事彻底改']);
    await queueDecision(page, 't-old', 'd-old', 2000, [SESSION_ID]);

    const rows = page.locator('.flow .decision-row');
    await expect(rows).toHaveCount(2);
    await expect(page.locator('.flow [data-kind="decision-card"]')).toHaveCount(2);
    const ids = await page
      .locator('.flow [data-kind="decision-card"]')
      .evaluateAll((nodes) => nodes.map((node) => node.getAttribute('data-decision')));
    expect(ids).toEqual(['d-old', 'd-new']);

    const oldCard = page.locator('[data-decision="d-old"]');
    await chooseAndSubmit(oldCard, 0);
    const done = page.locator('.flow [data-kind="decision-done"]');
    await expect(done).toHaveCount(1);
    await expect(done).toHaveAttribute('data-decision', 'd-old');
    await expect(done).toContainText(/定了：短版/);
    await expect(page.locator('.flow [data-kind="decision-card"]')).toHaveCount(1);
    await expect(page.locator('.flow [data-kind="decision-card"]')).toHaveAttribute(
      'data-decision',
      'd-new',
    );
    const kinds = await rows.evaluateAll((nodes) =>
      nodes.map((node) => node.firstElementChild?.getAttribute('data-kind')),
    );
    expect(kinds).toEqual(['decision-done', 'decision-card']);

    await page.waitForTimeout(10);
    await chooseAndSubmit(page.locator('[data-decision="d-new"]'), 0);
    await expect(done).toHaveCount(1);
    await expect(done).toHaveAttribute('data-decision', 'd-new');
    await expect(done).toContainText(/定了：新事短版/);
    await expect(page.locator('.flow [data-kind="decision-card"]')).toHaveCount(0);
  } finally {
    await electronApp.close();
  }
});

test('S27c 挂不上对话的决策在任务中心里开对话框', async () => {
  const { electronApp, page } = await launchApp();
  try {
    await expect(page.locator('.statusbar[data-connection="已连接"]')).toBeVisible();
    await page.setViewportSize({ width: 1440, height: 800 });
    await seedSession(page);
    await queueDecision(page, 't-dialog', 'd-dialog', 4000, []);
    await expect(page.locator('.flow [data-kind="decision-card"]')).toHaveCount(0);
    await openTaskCenter(page);
    await expect(page.getByRole('region', { name: '等你处理' })).toBeVisible();

    const item = page.getByRole('region', { name: '等你处理' }).getByText('等你定：用哪种改法？');
    await item.click();
    const dialog = page.locator('.dialog.decision-dialog');
    await expect(dialog).toBeVisible();
    await expect(dialog.locator('.dialog-title')).toHaveText('等你定');
    await expect(dialog.locator('[data-kind="decision-card"]')).toBeVisible();

    await chooseAndSubmit(dialog, 0);
    await expect(dialog.locator('[data-kind="decision-done"]')).toContainText(/定了：短版/);
    await expect(
      page.getByRole('region', { name: '等你处理' }).getByText('等你定：用哪种改法？'),
    ).toHaveCount(0);
  } finally {
    await electronApp.close();
  }
});

test('S27c 整板全空只出居中空态和去群里说', async () => {
  const { electronApp, page } = await launchApp();
  try {
    await expect(page.locator('.statusbar[data-connection="已连接"]')).toBeVisible();
    await page.setViewportSize({ width: 1440, height: 800 });
    // 第一次打开就有一条会话（页头写它的名字「新对话」）：输入框在，空态给「去群里说」
    await expect(
      page.getByRole('heading', { name: '新对话', exact: true, level: 2 }),
    ).toBeVisible();
    await expect(page.getByRole('textbox', { name: '消息输入框' })).toBeVisible();
    await openTaskCenter(page);
    await expect(page.locator('.tc-blank')).toContainText('还没有任务');
    await expect(
      page.locator('.tc-blank').getByRole('button', { name: '写下要做的事' }),
    ).toBeVisible();
    await seedSession(page);
    await expect(page.locator('.tc-blank')).toBeVisible();
    await expect(page.locator('.tc-blank')).toContainText('还没有任务');
    await expect(
      page.locator('.tc-blank').getByRole('button', { name: '写下要做的事' }),
    ).toBeVisible();
    await expect(page.locator('.tc-section')).toHaveCount(0);
    await expect(page.locator('.tc-section .tc-blank')).toHaveCount(0);
  } finally {
    await electronApp.close();
  }
});

test('S27c 临时新对话不借用群里上一张旧决策卡', async () => {
  const { electronApp, page } = await launchApp();
  try {
    await expect(page.locator('.statusbar[data-connection="已连接"]')).toBeVisible();
    await page.setViewportSize({ width: 1440, height: 800 });
    await seedSession(page);
    await queueDecision(page, 't-pending', 'd-pending', 2000, [SESSION_ID]);
    await expect(page.locator('.flow [data-decision="d-pending"]')).toBeVisible();
    await page.getByLabel('新对话', { exact: true }).click();
    await expect(page.getByText('新对话', { exact: true }).first()).toBeVisible();
    await expect(page.locator('.flow [data-decision="d-pending"]')).toHaveCount(0);
  } finally {
    await electronApp.close();
  }
});

test('S27c 没有 open 决策的 blocked 任务仍不算整板空', async () => {
  const { electronApp, page } = await launchApp();
  try {
    await expect(page.locator('.statusbar[data-connection="已连接"]')).toBeVisible();
    await page.setViewportSize({ width: 1440, height: 800 });
    await seedSession(page);
    // 先开页再灌状态：页一打开会向后端要一次真状态，晚灌的才不被盖掉。
    await openTaskCenter(page);
    await page.evaluate((sessionId) => {
      window.dispatchEvent(
        new CustomEvent('task-board-test-state', {
          detail: {
            tasks: [
              {
                id: 'blocked-only',
                title: '仍被决策门卡住的任务',
                status: 'blocked',
                sessionIds: [sessionId],
              },
            ],
            decisions: [],
            usageByGroup: [],
          },
        }),
      );
    }, SESSION_ID);
    await expect(page.locator('.tc-blank')).toHaveCount(0);
    await expect(page.locator('.tc-section')).toHaveCount(3);
  } finally {
    await electronApp.close();
  }
});
