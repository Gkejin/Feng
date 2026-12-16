// 覆盖：全部
import { expect, test, type Page } from '@playwright/test';
import { launchApp, SHOT_WIDTHS, THEMES } from './helpers/appWindow';
import {
  captureShot,
  prepareShotFrame,
  shotOutputDir,
  startShotSession,
} from './helpers/shotFixture';

const LONG_NAME = 'AlexandriaMontgomery';
// 名字在头像右边一行（走查第 1 条），放不下在末尾省略，悬停看全名
const FOUR_NAME = '王小明明';
const SIX_NAME = '欧阳司马长青';
// 比内容列还长的名字：只能省略，不能把时刻挤出这一行，也不能撑出横向滚动。
const OVERLONG_NAME = [
  'Wolfeschlegelsteinhausenbergerdorff Bartholomew Montgomery Alexandria Featherstonehaugh',
  'Cholmondeley Fitzwilliam Abernathy Worthington Kensington Pemberton Ravenscroft Thistlewood',
].join(' ');
const GROUP_ID = 'g-long-name-shot';
const MESSAGE = '先把这轮的结果汇总给我';

async function groups(page: Page, payload: Record<string, unknown>): Promise<void> {
  await page.evaluate(async (command) => {
    await (
      window as unknown as {
        fengApp: { groupsCommand(value: Record<string, unknown>): Promise<unknown> };
      }
    ).fengApp.groupsCommand(command);
  }, payload);
}

test('截图：时间线长名字在头像旁一行、悬停全名、不贴正文 · 浅深两色 · 1280 与 1024', async () => {
  test.setTimeout(900_000);
  const shotDir = await shotOutputDir('时间线');
  const { electronApp, page } = await launchApp();
  try {
    await groups(page, {
      op: 'createGroup',
      id: GROUP_ID,
      name: '周末出行安排',
      members: [
        { id: 'long-name-member', label: LONG_NAME },
        { id: 'four-name-member', label: FOUR_NAME },
        { id: 'six-name-member', label: SIX_NAME },
        { id: 'overlong-name-member', label: OVERLONG_NAME },
      ],
    });
    await groups(page, { op: 'switchGroup', groupId: GROUP_ID });

    for (const theme of THEMES) {
      for (const width of SHOT_WIDTHS) {
        await prepareShotFrame({ electronApp, page, theme, width });
        const sessionId = 's-long-name-' + theme + '-' + String(width);
        await startShotSession(page, GROUP_ID, sessionId);
        // 一次只发一个成员：同时发给几个人时回复排成并排卡片（4f63240 起），名字不在 64 宽的槽里。
        for (const memberId of [
          'long-name-member',
          'four-name-member',
          'six-name-member',
          'overlong-name-member',
        ]) {
          await groups(page, { op: 'send', sessionId, memberIds: [memberId], text: MESSAGE });
        }

        const reply = page.locator(`[data-entry="turn"][aria-label="${LONG_NAME}的回复"]`).last();
        await expect(reply).toBeVisible();
        const name = reply.locator('.entry-name');
        await expect(name).toHaveAttribute('title', LONG_NAME);

        // 名字在头像右边一行、正文上面，是普通文字：不加框不加底，放不下在词尾省略，悬停有全名（走查第 1 条）
        const layout = await name.evaluate((node) => {
          const element = node as HTMLElement;
          const style = getComputedStyle(element);
          const avatar = element
            .closest('.entry')
            ?.querySelector<HTMLElement>('.entry-avatar')
            ?.getBoundingClientRect();
          const body = element.closest('.entry')?.querySelector<HTMLElement>('.entry-body');
          const box = element.getBoundingClientRect();
          return {
            rows: Math.round(box.height / parseFloat(style.lineHeight)),
            whiteSpace: style.whiteSpace,
            border: style.borderTopWidth,
            background: style.backgroundColor,
            besideAvatar: avatar !== undefined && box.left >= avatar.right,
            aboveBody: body != null && box.bottom <= body.getBoundingClientRect().top + 1,
          };
        });
        expect(layout.rows).toBe(1);
        expect(layout.whiteSpace).toBe('nowrap');
        expect(layout.border).toBe('0px');
        expect(layout.background).toBe('rgba(0, 0, 0, 0)');
        expect(layout.besideAvatar).toBe(true);
        expect(layout.aboveBody).toBe(true);

        // 中文名字同样一行；头像只有一个
        for (const label of [FOUR_NAME, SIX_NAME]) {
          const cn = page.locator(`[data-entry="turn"][aria-label="${label}的回复"]`).last();
          await expect(cn).toBeVisible();
          await expect(cn.locator('.entry-name')).toHaveAttribute('title', label);
          await expect(cn.locator('.entry-avatar')).toHaveCount(1);
        }

        // 比整行还长的名字：一行内省略，页面不出横向滚动；悬停有全名
        const overlong = page
          .locator(`[data-entry="turn"][aria-label="${OVERLONG_NAME}的回复"]`)
          .last();
        await expect(overlong).toBeVisible();
        const overlongName = overlong.locator('.entry-name');
        await expect(overlongName).toHaveAttribute('title', OVERLONG_NAME);
        const longLayout = await overlongName.evaluate((node) => {
          const element = node as HTMLElement;
          const style = getComputedStyle(element);
          const body = element.closest('.entry')?.querySelector<HTMLElement>('.entry-body');
          const box = element.getBoundingClientRect();
          return {
            rows: Math.round(box.height / parseFloat(style.lineHeight)),
            clipped: element.scrollWidth > element.clientWidth + 1,
            aboveBody: body != null && box.bottom <= body.getBoundingClientRect().top + 1,
          };
        });
        expect(longLayout.rows).toBe(1);
        expect(longLayout.clipped).toBe(true);
        expect(longLayout.aboveBody).toBe(true);
        expect(
          await page.evaluate(
            () => document.documentElement.scrollWidth <= document.documentElement.clientWidth,
          ),
        ).toBe(true);

        // 无障碍扫描：时间线里的控件都得有可访问名字；名字槽的 title 已单独断言。
        const nameless = await page.locator('.flow button').evaluateAll((buttons) =>
          buttons
            .filter((button) => {
              const labelled = (button.getAttribute('aria-label') ?? '').trim();
              const titled = (button.getAttribute('title') ?? '').trim();
              const content = (button.textContent ?? '').trim();
              return labelled === '' && titled === '' && content === '';
            })
            .map((button) => button.outerHTML.slice(0, 120)),
        );
        expect(nameless).toEqual([]);

        await captureShot({
          page,
          dir: shotDir,
          subject: '时间线长名字头像旁一行',
          theme,
          width,
        });
      }
    }
  } finally {
    await electronApp.close();
  }
});
