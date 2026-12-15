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
// 成员回复的名字和时刻在头像右边、正文上面一行（0606c7c，真机复测第 1 条），不再竖排在 64 宽的名字槽里：
// 名字一行排开不折行，放不下在末尾省略，悬停 title 看全名；中文名同样一行。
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

test('截图：时间线长英文名在头像旁一行排开、太长省略、悬停全名、不贴正文 · 浅深两色 · 1280 与 1024', async () => {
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
        const name = reply.locator('.entry-side b');
        await expect(name).toHaveAttribute('title', LONG_NAME);

        // 验排出来的结果：名字在头像右边、正文上面一行，时刻跟名字同一行；名字不折行、不裁字，
        // 和正文同一条左边线，名字和时刻之间是头部那一行的列间距。
        const headOf = (label: string) =>
          page
            .locator(`[data-entry="turn"][aria-label="${label}的回复"]`)
            .last()
            .evaluate((node) => {
              const entry = node as HTMLElement;
              const name = entry.querySelector<HTMLElement>('.entry-head b');
              const time = entry.querySelector<HTMLElement>('.entry-head > span');
              const head = entry.querySelector<HTMLElement>('.entry-head');
              const avatar = entry.querySelector<HTMLElement>('.entry-avatar');
              const body = entry.querySelector<HTMLElement>('.entry-body');
              if (!name || !time || !head || !avatar || !body) return null;
              const style = getComputedStyle(name);
              const n = name.getBoundingClientRect();
              const t = time.getBoundingClientRect();
              const a = avatar.getBoundingClientRect();
              const b = body.getBoundingClientRect();
              const h = head.getBoundingClientRect();
              return {
                rows: Math.round(n.height / parseFloat(style.lineHeight)),
                whiteSpace: style.whiteSpace,
                clipped: name.scrollWidth > name.clientWidth + 1,
                besideAvatar: n.left >= a.right && n.top < a.bottom,
                timeSameLine: Math.abs(t.top - n.top) <= 4,
                aboveBody: n.bottom <= b.top + 1 && t.bottom <= b.top + 1,
                alignedWithBody: Math.abs(n.left - b.left) <= 1,
                nameToTime: t.left - n.right,
                headGap: parseFloat(getComputedStyle(head).columnGap),
                timeInsideHead: t.right <= h.right + 1 && t.width > 0,
              };
            });

        const layout = await headOf(LONG_NAME);
        expect(layout).not.toBeNull();
        expect(layout?.rows).toBe(1);
        expect(layout?.whiteSpace).toBe('nowrap');
        expect(layout?.clipped).toBe(false);
        expect(layout?.besideAvatar).toBe(true);
        expect(layout?.timeSameLine).toBe(true);
        expect(layout?.aboveBody).toBe(true);
        expect(layout?.alignedWithBody).toBe(true);
        expect(Math.abs((layout?.nameToTime ?? -1) - (layout?.headGap ?? 0))).toBeLessThanOrEqual(
          1,
        );

        // 英文只在词和词之间断开成块：每个词一块、各自不折行；这一行放得下，两个词都完整、不省略
        const words = await name.locator('.entry-name-word').evaluateAll((nodes) =>
          nodes.map((node) => {
            const element = node as HTMLElement;
            const line = parseFloat(getComputedStyle(element.parentElement!).lineHeight);
            return {
              text: element.textContent,
              oneLine: element.getBoundingClientRect().height <= line + 1,
              ellipsis: element.scrollWidth > element.clientWidth,
            };
          }),
        );
        expect(words.map((w) => w.text)).toEqual(['Alexandria', 'Montgomery']);
        expect(words.every((w) => w.oneLine)).toBe(true);
        expect(words.some((w) => w.ellipsis)).toBe(false);

        // 中文：四个字、六个字都在一行排开，和时刻同一行
        for (const label of [FOUR_NAME, SIX_NAME]) {
          const cn = page.locator(`[data-entry="turn"][aria-label="${label}的回复"]`).last();
          await expect(cn).toBeVisible();
          await expect(cn.locator('.entry-side b')).toHaveAttribute('title', label);
          const cnLayout = await headOf(label);
          expect(cnLayout?.rows).toBe(1);
          expect(cnLayout?.clipped).toBe(false);
          expect(cnLayout?.timeSameLine).toBe(true);
          expect(cnLayout?.aboveBody).toBe(true);
        }

        // 比整行还长的名字：一行内省略，时刻仍在这一行里看得见，页面不出横向滚动；悬停有全名
        const overlong = page
          .locator(`[data-entry="turn"][aria-label="${OVERLONG_NAME}的回复"]`)
          .last();
        await expect(overlong).toBeVisible();
        await expect(overlong.locator('.entry-side b')).toHaveAttribute('title', OVERLONG_NAME);
        const longLayout = await headOf(OVERLONG_NAME);
        expect(longLayout?.rows).toBe(1);
        expect(longLayout?.clipped).toBe(true);
        expect(longLayout?.timeSameLine).toBe(true);
        expect(longLayout?.timeInsideHead).toBe(true);
        expect(longLayout?.aboveBody).toBe(true);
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
