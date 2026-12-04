// 覆盖：plugins/dispatch
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, test, type Locator, type Page } from '@playwright/test';
import { launchApp, prepareShot, shotFileName, SHOT_WIDTHS, THEMES } from './helpers/appWindow';

const GROUP_ID = 'u27-decision-group';
const SESSION_ID = 'u27-decision-session';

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

async function chooseAndSubmit(page: Page, card: Locator, index = 0): Promise<void> {
  await card.locator('.decision-option').nth(index).click();
  await expect(card.locator('input[type="radio"]').nth(index)).toBeChecked();
  await card.getByRole('button', { name: '按这个做' }).click();
  await page.waitForTimeout(0);
}

async function frameDecisionGroup(page: Page, expectedRows: number): Promise<void> {
  const rows = page.locator('.flow .decision-row');
  await expect(rows).toHaveCount(expectedRows);
  await rows.first().evaluate((row) => {
    let scroller: HTMLElement | null = row.parentElement;
    while (scroller !== null) {
      const style = getComputedStyle(scroller);
      if (
        (style.overflowY === 'auto' || style.overflowY === 'scroll') &&
        scroller.scrollHeight > scroller.clientHeight
      ) {
        break;
      }
      scroller = scroller.parentElement;
    }
    if (scroller !== null) {
      const rowTop = row.getBoundingClientRect().top;
      const scrollerTop = scroller.getBoundingClientRect().top;
      scroller.scrollTop += rowTop - scrollerTop - 88;
    }
  });
  const boxes = await rows.evaluateAll((nodes) =>
    nodes.map((node) => {
      const box = node.getBoundingClientRect();
      return { top: box.top, bottom: box.bottom };
    }),
  );
  expect(boxes[0]?.top ?? 0).toBeGreaterThanOrEqual(80);
  expect(boxes.at(-1)?.bottom ?? 999).toBeLessThanOrEqual(1040);
}

async function seedShotSession(page: Page): Promise<void> {
  await groups(page, 'createGroup', { id: GROUP_ID, name: 'U27 决策群' });
  await groups(page, 'createSession', { id: SESSION_ID, groupId: GROUP_ID });
  await groups(page, 'message', {
    id: 'u27-message',
    sessionId: SESSION_ID,
    memberId: 'user',
    role: 'user',
    text: '这事该怎么做？',
    at: 1000,
  });
  await groups(page, 'switchGroup', { groupId: GROUP_ID });
}

async function queueShotDecision(
  page: Page,
  taskId: string,
  decisionId: string,
  createdAt: number,
  title: string,
  label: string,
): Promise<void> {
  await dispatch(page, 'queue', {
    taskId,
    title,
    groupId: GROUP_ID,
    memberIds: ['fake-member'],
    sessionIds: [SESSION_ID],
    text: '请给个做法。',
    createdAt,
  });
  await dispatch(page, 'decision', {
    taskId,
    decisionId,
    question: `${title}怎么处理？`,
    options: [
      {
        id: `${decisionId}-short`,
        label,
        files: ['甲文件', '乙文件'],
        estimateMinutes: 3,
        reversible: true,
        confidence: 'certain',
        recommended: true,
      },
      {
        id: `${decisionId}-long`,
        label: '彻底改',
        files: ['甲文件'],
        estimateMinutes: 90,
        reversible: false,
        confidence: 'likely',
        recommended: false,
      },
    ],
    createdAt,
  });
}

test('U27 时间线决策卡截图：没定 / 已定 · 浅深两色 · 1280 与 1024', async () => {
  test.setTimeout(240_000);
  const shotDir = test.info().outputPath('截图');
  await mkdir(shotDir, { recursive: true });
  const { electronApp, page } = await launchApp();
  try {
    await expect(page.locator('.statusbar[data-connection="已连接"]')).toBeVisible();
    await groups(page, 'createGroup', { id: GROUP_ID, name: 'U27 决策群' });
    await groups(page, 'createSession', { id: SESSION_ID, groupId: GROUP_ID });
    await groups(page, 'message', {
      id: 'u27-message',
      sessionId: SESSION_ID,
      memberId: 'user',
      role: 'user',
      text: '这事该怎么做？',
      at: 1000,
    });
    await groups(page, 'switchGroup', { groupId: GROUP_ID });
    await dispatch(page, 'queue', {
      taskId: 't-shot',
      title: '选改法',
      groupId: GROUP_ID,
      memberIds: ['fake-member'],
      sessionIds: [SESSION_ID],
      text: '请给个做法。',
      createdAt: 2000,
    });
    await dispatch(page, 'decision', {
      taskId: 't-shot',
      decisionId: 'd-shot',
      question: '用哪种改法？',
      options: [
        {
          id: 'short',
          label: '短版',
          files: ['甲文件', '乙文件'],
          estimateMinutes: 3,
          reversible: true,
          confidence: 'certain',
          recommended: true,
        },
        {
          id: 'long',
          label: '彻底改',
          files: ['甲文件'],
          estimateMinutes: 90,
          reversible: false,
          confidence: 'likely',
          recommended: false,
        },
      ],
      createdAt: 2000,
    });

    const card = page.locator('.flow [data-kind="decision-card"]');
    for (const theme of THEMES) {
      for (const width of SHOT_WIDTHS) {
        await prepareShot({ electronApp, page, theme, width });
        await expect(card).toBeVisible();
        await expect(page.locator('[role="dialog"]')).toHaveCount(0);
        await page.screenshot({
          path: join(shotDir, shotFileName('时间线决策卡-没定', theme, width)),
          animations: 'disabled',
        });
      }
    }

    await page.setViewportSize({ width: 1440, height: 800 });
    await chooseAndSubmit(page, card, 0);
    await expect(page.locator('.flow [data-kind="decision-done"]')).toContainText(/定了：短版/);
    for (const theme of THEMES) {
      for (const width of SHOT_WIDTHS) {
        await prepareShot({ electronApp, page, theme, width });
        await expect(page.locator('.flow [data-kind="decision-done"]')).toBeVisible();
        await expect(page.locator('[role="dialog"]')).toHaveCount(0);
        await page.screenshot({
          path: join(shotDir, shotFileName('时间线决策卡-已定', theme, width)),
          animations: 'disabled',
        });
      }
    }
  } finally {
    await electronApp.close();
  }
});

test('U27 时间线决策卡截图：一对话两张没定，整组入画', async () => {
  test.setTimeout(180_000);
  const shotDir = test.info().outputPath('截图');
  await mkdir(shotDir, { recursive: true });
  const { electronApp, page } = await launchApp();
  try {
    await expect(page.locator('.statusbar[data-connection="已连接"]')).toBeVisible();
    await seedShotSession(page);
    await queueShotDecision(page, 't-multi-a', 'd-multi-a', 2000, '先改入口', '短版甲');
    await queueShotDecision(page, 't-multi-c', 'd-multi-c', 4000, '最后补测试', '短版丙');
    await expect(page.locator('.flow [data-kind="decision-card"]')).toHaveCount(2);

    for (const theme of THEMES) {
      for (const width of SHOT_WIDTHS) {
        await prepareShot({ electronApp, page, theme, width });
        await page.setViewportSize({ width, height: 1080 });
        await frameDecisionGroup(page, 2);
        await page.screenshot({
          path: join(shotDir, shotFileName('时间线决策卡-一对话多张', theme, width)),
          animations: 'disabled',
        });
      }
    }
  } finally {
    await electronApp.close();
  }
});

test('U27 时间线决策卡截图：两张没定一条已定，整组入画', async () => {
  test.setTimeout(180_000);
  const shotDir = test.info().outputPath('截图');
  await mkdir(shotDir, { recursive: true });
  const { electronApp, page } = await launchApp();
  try {
    await expect(page.locator('.statusbar[data-connection="已连接"]')).toBeVisible();
    await seedShotSession(page);
    await queueShotDecision(page, 't-multi-a', 'd-multi-a', 2000, '先改入口', '短版甲');
    await queueShotDecision(page, 't-multi-b', 'd-multi-b', 3000, '再改引用', '短版乙');
    await queueShotDecision(page, 't-multi-c', 'd-multi-c', 4000, '最后补测试', '短版丙');
    await chooseAndSubmit(page, page.locator('[data-decision="d-multi-b"]'), 0);
    await expect(page.locator('.flow [data-kind="decision-done"]')).toHaveAttribute(
      'data-decision',
      'd-multi-b',
    );

    for (const theme of THEMES) {
      for (const width of SHOT_WIDTHS) {
        await prepareShot({ electronApp, page, theme, width });
        await page.setViewportSize({ width, height: 1080 });
        await frameDecisionGroup(page, 3);
        await expect(page.locator('.flow [data-kind="decision-done"]')).toContainText('定了：');
        await page.screenshot({
          path: join(shotDir, shotFileName('时间线决策卡-两张没定一条已定', theme, width)),
          animations: 'disabled',
        });
      }
    }
  } finally {
    await electronApp.close();
  }
});

test('U27 时间线决策卡截图：长任务标题浅深各一张', async () => {
  test.setTimeout(180_000);
  const shotDir = test.info().outputPath('截图');
  await mkdir(shotDir, { recursive: true });
  const { electronApp, page } = await launchApp();
  try {
    await expect(page.locator('.statusbar[data-connection="已连接"]')).toBeVisible();
    await seedShotSession(page);
    const longTitle =
      '把记忆系统规划里关于任务清单、决策门、时间线归档和成员接手说明的旧文档全部逐项核对并同步到最新实现';
    await queueShotDecision(page, 't-long', 'd-long', 2000, longTitle, '按新规格改');
    for (const theme of THEMES) {
      await prepareShot({ electronApp, page, theme, width: 1280 });
      const card = page.locator('.flow [data-decision="d-long"]');
      await expect(card).toBeVisible();
      await expect(card.locator('.slip-head-note')).toHaveAttribute('title', longTitle);
      await page.screenshot({
        path: join(shotDir, shotFileName('时间线决策卡-长任务标题', theme, 1280)),
        animations: 'disabled',
      });
    }
  } finally {
    await electronApp.close();
  }
});
