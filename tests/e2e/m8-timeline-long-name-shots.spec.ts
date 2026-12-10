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
// 规格 03 第 44 行：四个字一行，五到八个字两行，英文按词断，两行放不下省略
const FOUR_NAME = '王小明明';
const SIX_NAME = '欧阳司马长青';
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

test('截图：时间线长英文名整名换行、悬停全名、不贴正文 · 浅深两色 · 1280 与 1024', async () => {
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
      ],
    });
    await groups(page, { op: 'switchGroup', groupId: GROUP_ID });

    for (const theme of THEMES) {
      for (const width of SHOT_WIDTHS) {
        await prepareShotFrame({ electronApp, page, theme, width });
        const sessionId = 's-long-name-' + theme + '-' + String(width);
        await startShotSession(page, GROUP_ID, sessionId);
        // 一次只发一个成员：同时发给几个人时回复排成并排卡片（4f63240 起），名字不在 64 宽的槽里。
        for (const memberId of ['long-name-member', 'four-name-member', 'six-name-member']) {
          await groups(page, { op: 'send', sessionId, memberIds: [memberId], text: MESSAGE });
        }

        const reply = page.locator(`[data-entry="turn"][aria-label="${LONG_NAME}的回复"]`).last();
        await expect(reply).toBeVisible();
        const name = reply.locator('.entry-side b');
        await expect(name).toHaveAttribute('title', LONG_NAME);

        // 验排出来的结果：整名排在槽里、不裁字，且名字槽与正文之间留够 16 的列间距。
        const layout = await name.evaluate((node) => {
          const element = node as HTMLElement;
          const style = getComputedStyle(element);
          const body = element.closest('.entry')?.querySelector<HTMLElement>('.entry-body');
          return {
            rows: Math.round(element.getBoundingClientRect().height / parseFloat(style.lineHeight)),
            whiteSpace: style.whiteSpace,
            clipped: element.scrollWidth > element.clientWidth + 1,
            gap:
              body == null
                ? -1
                : body.getBoundingClientRect().left - element.getBoundingClientRect().right,
          };
        });
        expect(layout.rows).toBe(2);
        expect(layout.whiteSpace).toBe('normal');
        expect(layout.clipped).toBe(false);
        expect(layout.gap).toBeGreaterThanOrEqual(15.9);

        // 英文只在词和词之间断：每个词一块、各占一行不再折，太长的词在词尾省略；悬停有全名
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
        expect(words[1]?.ellipsis).toBe(true);

        // 中文：四个字一行，六个字两行；名字和时刻之间 4
        for (const [label, rows] of [
          [FOUR_NAME, 1],
          [SIX_NAME, 2],
        ] as const) {
          const cn = page.locator(`[data-entry="turn"][aria-label="${label}的回复"]`).last();
          await expect(cn).toBeVisible();
          const cnName = cn.locator('.entry-side b');
          await expect(cnName).toHaveAttribute('title', label);
          const cnLayout = await cnName.evaluate((node) => {
            const element = node as HTMLElement;
            const style = getComputedStyle(element);
            return {
              rows: Math.round(
                element.getBoundingClientRect().height / parseFloat(style.lineHeight),
              ),
              toTime: parseFloat(style.marginBottom),
            };
          });
          expect(cnLayout.rows).toBe(rows);
          expect(Math.round(cnLayout.toTime)).toBe(4);
        }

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
          subject: '时间线长名字整名换行',
          theme,
          width,
        });
      }
    }
  } finally {
    await electronApp.close();
  }
});
