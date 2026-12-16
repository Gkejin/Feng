// 覆盖：plugins/render-run
import { expect, test, type Page } from '@playwright/test';
import { launchApp, reviewShots } from './helpers/appWindow';

const FAKE = { id: 'fake-member', label: '假成员（M5）' };

type TestWindow = Window & {
  fengApp: Window['fengApp'] & {
    groupsCommand(payload: Record<string, unknown>): Promise<unknown>;
    renderRunCommand(payload: { op: string; payload?: Record<string, unknown> }): Promise<unknown>;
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

/** 执行条上的确定性标记：确定的不标，可能、拿不准只有字、没有底色和边框，拿不准的摘要换成口语说法。 */
test('S18 执行条三档确定性标记', async () => {
  test.setTimeout(120000);
  const { electronApp, page } = await launchApp();
  try {
    await expect(page.locator('.statusbar[data-connection="已连接"]')).toBeVisible();
    await groups(page, { op: 'createGroup', id: 'g-s18', name: 'S18', members: [FAKE] });
    await groups(page, { op: 'switchGroup', groupId: 'g-s18' });
    // 没 @ 谁时按分工规则发给风；要点假成员的执行条就得点名它
    await say(page, '@fake-member m6-kinds compact');
    const work = page.getByRole('region', { name: FAKE.label + '的执行过程' });
    await expect(work.locator('.work-toggle')).toBeVisible({ timeout: 15000 });
    // 确定性说的是交回来的结果：还在做、等批准时不出标记。先等这一轮停下，
    // 下面「确定不标字」那条才是真看过，不是因为还在跑才没有。
    await expect(work).not.toHaveClass(/\bis-(?:running|waiting)\b/u, { timeout: 30000 });

    // 界面也会为别的会话（左栏、@ 菜单的会话页签）取状态，最后一份不一定是这个对话的：
    // 按正文里有刚才那句话认出这个对话。
    const groupSessionId = await electronApp.evaluate(
      () =>
        (
          globalThis as typeof globalThis & {
            __fengAppDebug?: {
              readonly groupStates?: readonly {
                readonly sessionId?: string;
                readonly page?: { readonly messages?: readonly { readonly text?: string }[] };
              }[];
            };
          }
        ).__fengAppDebug?.groupStates
          ?.slice()
          .reverse()
          .find((item) =>
            (item.page?.messages ?? []).some((message) =>
              (message.text ?? '').includes('m6-kinds compact'),
            ),
          )?.sessionId ?? '',
    );
    expect(groupSessionId).not.toBe('');
    const sessionId = groupSessionId + '~' + FAKE.id;

    // 确定的不标字：「确定」挨着摘要像一颗确认按钮（走查第 67 条）；只标可能、拿不准
    await page.evaluate(
      async ({ id }) => {
        await (window as unknown as TestWindow).fengApp.renderRunCommand({
          op: 'determinacy',
          payload: { level: 'certain', summary: '已核实', sessionId: id },
        });
      },
      { id: sessionId },
    );
    await expect(work.locator('.work-certainty')).toHaveCount(0);
    for (const [level, word] of [
      ['likely', '可能'],
      ['uncertain', '拿不准'],
    ] as const) {
      await page.evaluate(
        async ({ value, id }) => {
          await (window as unknown as TestWindow).fengApp.renderRunCommand({
            op: 'determinacy',
            payload: { level: value, summary: '这一步不确定', sessionId: id },
          });
        },
        { value: level, id: sessionId },
      );
      const mark = work.locator('.work-certainty');
      await expect(mark).toHaveText(word, { timeout: 15000 });
      const look = await mark.evaluate((element) => {
        const style = getComputedStyle(element);
        return {
          background: style.backgroundColor,
          border: style.borderTopWidth,
          cursor: style.cursor,
        };
      });
      expect(look.background).toBe('rgba(0, 0, 0, 0)');
      expect(look.border).toBe('0px');
      expect(look.cursor).not.toBe('pointer');
    }
    const nonInteractive = await work.locator('.work-certainty').evaluate((element) => ({
      tag: element.tagName,
      tabIndex: (element as HTMLElement).tabIndex,
    }));
    expect(nonInteractive.tag).toBe('SPAN');
    expect(nonInteractive.tabIndex).toBeLessThan(0);
    await expect(work.locator('.work-summary')).toContainText('这一步的结果没核实');
    const rowHeight = await work
      .locator('.work-row')
      .evaluate((element) => element.getBoundingClientRect().height);
    expect(rowHeight).toBeGreaterThanOrEqual(38);
    expect(rowHeight).toBeLessThanOrEqual(39);
    await expect(work).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
  } finally {
    await electronApp.close();
  }
});

/** 没成的那一步：证据下面「改这一步再跑」「整轮重跑」，浮层三个选项，选了以后填好原值。 */
test('S18 没成那一步：改这一步再跑的浮层和表单', async () => {
  test.setTimeout(240000);
  const { electronApp, page } = await launchApp();
  try {
    await expect(page.locator('.statusbar[data-connection="已连接"]')).toBeVisible();
    await groups(page, { op: 'createGroup', id: 'g-s18-fail', name: 'S18 没成', members: [FAKE] });
    await say(page, 's18-fail 跑一下报表的单测');
    const retry = page.getByRole('button', { name: '改这一步再跑' });
    await expect(retry).toBeVisible({ timeout: 15000 });
    await expect(page.getByRole('button', { name: '整轮重跑' })).toBeVisible();
    // 失败说明写成员实际报的错（走查第 6 条），不是「暂时无法识别的错误」
    await expect(page.locator('[data-kind="step-reason"]')).toContainText(
      'Tests: 1 failed, 4 passed',
    );
    await expect(page.getByText('遇到暂时无法识别的错误')).toHaveCount(0);
    // 「整轮重跑」不折成两行（走查第 5 条）
    const rerunAll = await page.getByRole('button', { name: '整轮重跑' }).evaluate((element) => ({
      height: element.getBoundingClientRect().height,
      line: parseFloat(getComputedStyle(element).lineHeight),
    }));
    expect(rerunAll.height).toBeLessThan(rerunAll.line * 1.8);
    // 不自动抢焦点
    await expect(retry).not.toBeFocused();
    const show = async (): Promise<void> => {
      await retry.scrollIntoViewIfNeeded();
    };
    await reviewShots({
      electronApp,
      page,
      screen: 'S18',
      subject: 'S18-没成那一步',
      arrange: show,
    });

    const popover = page.locator('.rerun-popover');
    const open = async (): Promise<void> => {
      await show();
      if (!(await popover.isVisible())) await retry.click();
      await expect(popover).toBeVisible();
    };
    await open();
    for (const label of ['换个位置', '换个命令', '只动这几个文件']) {
      await expect(popover.getByRole('button', { name: label })).toBeVisible();
    }
    await reviewShots({
      electronApp,
      page,
      screen: 'S18',
      subject: 'S18-改这一步-三个选项',
      arrange: open,
    });

    await popover.getByRole('button', { name: '换个命令' }).click();
    await expect(popover.getByRole('textbox', { name: '新的命令' })).toHaveValue(
      'npm test -- src/report.test.ts',
    );
    await expect(popover.getByRole('button', { name: '按这个再跑' })).toBeVisible();
    await expect(popover.getByRole('button', { name: '不改了' })).toBeVisible();
    // 换档时浮层会关，再打开回到三个选项：这一张要重新点「换个命令」
    const openParams = async (): Promise<void> => {
      await open();
      const field = popover.getByRole('textbox', { name: '新的命令' });
      if (!(await field.isVisible()))
        await popover.getByRole('button', { name: '换个命令' }).click();
      await expect(field).toBeVisible();
    };
    await reviewShots({
      electronApp,
      page,
      screen: 'S18',
      subject: 'S18-改这一步-换个命令',
      arrange: openParams,
    });

    await popover.getByRole('button', { name: '不改了' }).click();
    await expect(popover).toHaveCount(0);
  } finally {
    await electronApp.close();
  }
});
