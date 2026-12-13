// 覆盖：plugins/dispatch plugins/task-board
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { launchApp, prepareShot, shotFileName, SHOT_WIDTHS, THEMES } from './helpers/appWindow';

type TestWindow = Window & {
  fengApp: Window['fengApp'] & {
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

async function injectBoard(
  page: Page,
  usageByGroup: readonly Record<string, unknown>[],
): Promise<void> {
  await page.evaluate((rows) => {
    window.dispatchEvent(
      new CustomEvent('task-board-test-state', {
        detail: { tasks: [], decisions: [], usageByGroup: rows },
      }),
    );
  }, usageByGroup);
}

function day(offset = 0): string {
  const date = new Date();
  date.setDate(date.getDate() + offset);
  return [
    date.getFullYear(),
    String(date.getMonth() + 1).padStart(2, '0'),
    String(date.getDate()).padStart(2, '0'),
  ].join('-');
}

const FAKE = { id: 'fake-member', label: '假成员（M5）' };
const CLAUDE = { id: 'claude-code', label: 'Claude Code' };

async function seed(page: Page): Promise<void> {
  // 报用量的成员都在群里：用量浮层的成员名跟界面别处一样，从各群名单里认
  await groups(page, 'createGroup', { id: 'g-usage-a', name: '纸面编辑群', members: [FAKE] });
  await groups(page, 'createGroup', {
    id: 'g-usage-b',
    name: '接口整理群',
    members: [FAKE, CLAUDE],
  });
  await injectBoard(page, [
    {
      groupId: 'g-usage-a',
      day: day(),
      memberId: 'fake-member',
      used: 1280000,
      size: 2000000,
      cost: 1.23,
      currency: 'CNY',
      tokenReported: true,
      costReported: true,
    },
    {
      groupId: 'g-usage-a',
      day: day(-1),
      memberId: 'fake-member',
      used: 640000,
      size: 2000000,
      cost: 0.77,
      currency: 'CNY',
      tokenReported: true,
      costReported: true,
    },
    {
      groupId: 'g-usage-b',
      day: day(),
      memberId: 'claude-code',
      used: 320000,
      size: 2000000,
      cost: 0.4,
      currency: 'USD',
      tokenReported: true,
      costReported: true,
    },
    {
      groupId: 'g-usage-b',
      day: day(),
      memberId: 'fake-member',
      used: 0,
      size: 0,
      cost: 1.23,
      currency: '',
      tokenReported: false,
      costReported: true,
    },
    {
      groupId: 'g-usage-a',
      day: day(-40),
      memberId: 'fake-member',
      used: 9999999,
      size: 2000000,
      cost: 99,
      currency: 'CNY',
      tokenReported: true,
      costReported: true,
    },
  ]);
}

async function openUsage(page: Page): Promise<void> {
  await page.locator('[data-kind="usage-trigger"]').click();
  await expect(page.locator('[data-kind="usage-popover"]')).toBeVisible();
}

test('S28b 假成员报用量：按群汇总、按时间切换、成员展开，只报花费不写 0', async () => {
  const { electronApp, page } = await launchApp();
  try {
    await expect(page.locator('.statusbar[data-connection="已连接"]')).toBeVisible();
    await page.setViewportSize({ width: 1280, height: 800 });
    await seed(page);
    await openUsage(page);

    const popover = page.locator('[data-kind="usage-popover"]');
    const groups = popover.locator('[data-kind="usage-group"]');
    await expect(groups).toHaveCount(2);
    await expect(groups.first()).toContainText('纸面编辑群');
    await expect(groups.first()).toContainText('占用 192 万');
    await expect(groups.first()).toContainText('花费 ¥2.00');
    await expect(groups.nth(1)).toContainText('接口整理群');
    await expect(groups.nth(1)).toContainText('占用 32 万');
    await expect(groups.nth(1)).toContainText('多币种：$0.40 + 1.23（没报币种）');
    await expect(groups.nth(1)).not.toContainText('$1.63');
    await expect(popover).toContainText('按成员每轮上报的占用累加');

    await groups.nth(1).locator('.usage-group-head').click();
    const costOnly = groups
      .nth(1)
      .locator('[data-kind="usage-member"]')
      .filter({ hasText: '假成员' });
    await expect(costOnly).toContainText('没报用量');
    await expect(costOnly).toContainText('花费 1.23（没报币种）');
    await expect(costOnly).not.toContainText('不上报用量');
    await expect(costOnly).not.toContainText('占用 0');
    const seal = costOnly.locator('[data-kind="usage-member-seal"]');
    await expect(seal).toBeVisible();
    await expect(seal).toHaveText('假');
    await expect(seal).toHaveCSS('width', '16px');
    await expect(seal).toHaveCSS('height', '16px');

    await page.getByRole('tab', { name: '今天' }).click();
    await expect(groups.first()).toContainText('占用 128 万');
    await expect(groups.first()).toContainText('花费 ¥1.23');
    await page.getByRole('tab', { name: '30 天' }).click();
    await expect(groups.first()).toContainText('占用 192 万');
    await expect(popover).not.toContainText('999 万');
  } finally {
    await electronApp.close();
  }
});

test('S28b 只报花费的群按花费排序并出进度条', async () => {
  const { electronApp, page } = await launchApp();
  try {
    await expect(page.locator('.statusbar[data-connection="已连接"]')).toBeVisible();
    await page.setViewportSize({ width: 1280, height: 800 });
    await groups(page, 'createGroup', { id: 'g-cost-a', name: '花费多的群' });
    await groups(page, 'createGroup', { id: 'g-cost-b', name: '花费少的群' });
    await injectBoard(page, [
      {
        groupId: 'g-cost-a',
        day: day(),
        memberId: 'fake-member',
        used: 0,
        size: 0,
        cost: 1.23,
        currency: 'CNY',
        tokenReported: false,
        costReported: true,
      },
      {
        groupId: 'g-cost-b',
        day: day(),
        memberId: 'fake-member',
        used: 0,
        size: 0,
        cost: 0.4,
        currency: 'CNY',
        tokenReported: false,
        costReported: true,
      },
    ]);
    await openUsage(page);
    const groupRows = page.locator('[data-kind="usage-group"]');
    await expect(groupRows).toHaveCount(2);
    await expect(groupRows.first()).toContainText('花费多的群');
    await expect(groupRows.first()).toContainText('没报用量');
    await expect(groupRows.first().locator('.usage-group-bar span')).toHaveAttribute(
      'style',
      /width: 100%/,
    );
    await expect(groupRows.nth(1).locator('.usage-group-bar span')).toHaveAttribute(
      'style',
      /width: 32\./,
    );
    await expect(page.locator('.usage-footnote')).toContainText('只有花费时按花费比');
  } finally {
    await electronApp.close();
  }
});

test('S28b 旧口径只在完全没有按群数据时兜底', async () => {
  const { electronApp, page } = await launchApp();
  try {
    await expect(page.locator('.statusbar[data-connection="已连接"]')).toBeVisible();
    await page.evaluate(
      (detail) => {
        window.dispatchEvent(new CustomEvent('s25-test-event', { detail }));
      },
      {
        type: 'usage/updated',
        payload: {
          memberId: 'legacy-member',
          used: 2000,
          size: 10000,
          cost: 0.2,
          currency: 'CNY',
          at: Date.now(),
        },
      },
    );
    await injectBoard(page, [
      {
        groupId: 'g-old',
        day: day(-40),
        memberId: 'fake-member',
        used: 100,
        size: 1000,
        tokenReported: true,
        costReported: false,
        estimated: false,
      },
    ]);
    await openUsage(page);
    // 弹层里「订阅额度」和「对话占用」各有自己的空态，两处都叫 .usage-empty：这句只认对话占用那条。
    await expect(
      page.locator('[data-kind="usage-popover"]').getByText('这段时间还没有用量记录'),
    ).toBeVisible();
    await expect(page.locator('.usage-legacy')).toHaveCount(0);
  } finally {
    await electronApp.close();
  }
});

test('S28b 估算的数在群行和成员行标估算', async () => {
  const { electronApp, page } = await launchApp();
  try {
    await expect(page.locator('.statusbar[data-connection="已连接"]')).toBeVisible();
    await page.setViewportSize({ width: 1280, height: 800 });
    await groups(page, 'createGroup', { id: 'g-estimated', name: '估算群' });
    await injectBoard(page, [
      {
        groupId: 'g-estimated',
        day: day(),
        memberId: 'fake-member',
        used: 1280000,
        size: 2000000,
        cost: 1.23,
        currency: 'CNY',
        tokenReported: true,
        costReported: true,
        estimated: true,
      },
    ]);
    await openUsage(page);
    const group = page.locator('[data-kind="usage-group"]');
    await expect(group).toContainText('占用 128 万（估算）');
    await expect(group).toContainText('花费 ¥1.23（估算）');
    await expect(page.locator('.usage-footnote')).toContainText('估算的数标「估算」');
    await group.locator('.usage-group-head').click();
    const member = group.locator('[data-kind="usage-member"]');
    await expect(member).toContainText('128 万（估算）');
    await expect(member).toContainText('花费 ¥1.23（估算）');
  } finally {
    await electronApp.close();
  }
});

test('S28b 用量截图：按群汇总与仅报花费 · 浅深两色 · 1280 与 1024', async () => {
  test.setTimeout(180_000);
  const shotDir = test.info().outputDir;
  await mkdir(shotDir, { recursive: true });
  const { electronApp, page } = await launchApp();
  try {
    await expect(page.locator('.statusbar[data-connection="已连接"]')).toBeVisible();
    await seed(page);
    for (const theme of THEMES) {
      for (const width of SHOT_WIDTHS) {
        await prepareShot({ electronApp, page, theme, width });
        await openUsage(page);
        const second = page.locator('[data-kind="usage-group"]').nth(1);
        await second.locator('.usage-group-head').click();
        await expect(second).toContainText('没报用量');
        await page.screenshot({
          path: join(shotDir, shotFileName('按群用量-展开成员', theme, width)),
          animations: 'disabled',
        });
        await page.locator('[data-kind="usage-trigger"]').click();
      }
    }
  } finally {
    await electronApp.close();
  }
});
