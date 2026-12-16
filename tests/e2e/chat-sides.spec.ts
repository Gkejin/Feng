// 覆盖：plugins/chat/client/ui apps/ui/src/components/inbox apps/ui/src/styles
import { join } from 'node:path';
import { expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { capturing, launchApp, prepareShot, shotOutputDir } from './helpers/appWindow';
import { say } from './helpers/chat';

/**
 * 界面设计规范两条（docs/方案/界面设计规范摘要.md）：
 * 对话左右——你发的话靠右（气泡），成员的回复靠左、带头像和名字；
 * 留白有分寸——成员正文铺满整行减名字槽、一行最多约 60 字，宽屏多出的地方给两边栏和整行，不在中栏两边留大片空框，窄窗不横滚。
 * 全程只用 M5 假成员。
 */

const FAKE = { id: 'fake-member', label: '假成员（M5）' };
const LONG =
  '这一句故意写得很长，用来量成员回复每行能放多少个字：正文应该按阅读宽度收住，宽屏时不该一路铺满整个中栏，窄窗时也不该挤到看不清，左右两边的留白要有分寸，所以这里再多写几句凑够三四行的长度。';

async function newGroup(page: Page, name: string): Promise<void> {
  await page
    .locator('.side-sec')
    .filter({ hasText: '帮手小组' })
    .getByRole('button', { name: '新建' })
    .click();
  const dialog = page.getByRole('dialog', { name: '新建帮手小组' });
  await dialog.getByLabel('小组名称').fill(name);
  await dialog.getByRole('checkbox', { name: FAKE.label, exact: true }).check();
  await dialog.getByRole('button', { name: '新建小组' }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByRole('heading', { name, level: 2 })).toBeVisible();
}

interface Geometry {
  layout: string | null;
  flowLeft: number;
  flowRight: number;
  rowLeft: number;
  rowRight: number;
  userLeft: number;
  userRight: number;
  turnLeft: number;
  turnRight: number;
  turnChars: number;
  hasAvatar: boolean;
  hasName: boolean;
  avatarCount: number;
  /** 名字在头像右边同一行（不是竖排在头像下面），在正文上面。 */
  nameBesideAvatar: boolean;
  noHorizontalScroll: boolean;
}

async function geometry(page: Page): Promise<Geometry> {
  return page.evaluate(() => {
    const box = (selector: string): DOMRect => {
      const element = document.querySelector(selector);
      if (element === null) throw new Error(`找不到 ${selector}`);
      return element.getBoundingClientRect();
    };
    const turns = [...document.querySelectorAll('[data-entry="turn"]')];
    const turn = turns[turns.length - 1];
    const users = [...document.querySelectorAll('[data-entry="user"]')];
    const user = users[users.length - 1];
    if (turn === undefined || user === undefined) throw new Error('时间线上没有一问一答');
    const turnText = turn.querySelector('.entry-text');
    const userText = user.querySelector('.entry-text');
    if (turnText === null || userText === null) throw new Error('找不到正文');
    const flow = box('.col-center .flow');
    const row = turn.getBoundingClientRect();
    const turnBox = turnText.getBoundingClientRect();
    const userBox = userText.getBoundingClientRect();
    const fontSize = parseFloat(getComputedStyle(turnText).fontSize);
    return {
      layout: document.querySelector('.app')?.getAttribute('data-layout') ?? null,
      flowLeft: flow.left,
      flowRight: flow.right,
      rowLeft: row.left,
      rowRight: row.right,
      userLeft: userBox.left,
      userRight: userBox.right,
      turnLeft: turnBox.left,
      turnRight: turnBox.right,
      turnChars: turnBox.width / fontSize,
      hasAvatar: turn.querySelector('.entry-avatar') !== null,
      hasName: (turn.querySelector('.entry-name')?.textContent ?? '').trim() !== '',
      // 只有一个头像：名字是旁边的普通文字（走查第 1 条），时刻挪到消息下面那行
      avatarCount: turn.querySelectorAll('.entry-avatar').length,
      nameBesideAvatar: (() => {
        const avatar = turn.querySelector('.entry-avatar')?.getBoundingClientRect();
        const name = turn.querySelector('.entry-name')?.getBoundingClientRect();
        if (avatar === undefined || name === undefined) return false;
        return (
          name.left >= avatar.right && name.top < avatar.bottom && name.bottom <= turnBox.top + 1
        );
      })(),
      noHorizontalScroll:
        document.documentElement.scrollWidth <= document.documentElement.clientWidth,
    };
  });
}

async function at(electronApp: ElectronApplication, page: Page, width: number): Promise<Geometry> {
  await prepareShot({ electronApp, page, theme: 'light', width });
  await page.locator('[data-entry="turn"]').last().scrollIntoViewIfNeeded();
  if (capturing('聊天左右')) {
    await page.screenshot({ path: join(shotOutputDir(), `聊天左右-${width}.png`) });
  }
  return geometry(page);
}

test('对话左右与留白：你的话靠右，成员靠左带头像名字；正文按阅读宽度收，宽屏不留大片空框', async () => {
  test.setTimeout(180_000);
  const { electronApp, page } = await launchApp();
  try {
    await expect(page.locator('.statusbar[data-connection="已连接"]')).toBeVisible();
    await prepareShot({ electronApp, page, theme: 'light', width: 1440 });
    await newGroup(page, '左右');
    await say(page, LONG);
    const flow = page.getByRole('log', { name: '对话消息' });
    await expect(flow.getByText(`收到第 1 轮：${LONG}`)).toBeVisible();

    for (const width of [1024, 1440, 2048]) {
      const g = await at(electronApp, page, width);
      // 窄窗先收侧栏，不横滚
      expect(g.noHorizontalScroll, `${width} 不横滚`).toBe(true);
      // 成员靠左、带头像和名字
      expect(g.hasAvatar, `${width} 成员有头像`).toBe(true);
      expect(g.hasName, `${width} 成员有名字`).toBe(true);
      // 真机复测：名字和头像别竖着挤一列；名字在头像右边、正文上面；只有一个头像（走查第 1 条）
      expect(g.nameBesideAvatar, `${width} 名字在头像旁一行`).toBe(true);
      expect(g.avatarCount, `${width} 只有一个头像`).toBe(1);
      // 你的气泡贴整行右边，成员正文从左边名字槽后面开始
      expect(Math.abs(g.userRight - g.rowRight), `${width} 你的话贴右`).toBeLessThanOrEqual(2);
      expect(g.turnLeft - g.rowLeft, `${width} 成员正文在名字槽后`).toBeLessThanOrEqual(100);
      // 成员正文铺满整行减名字槽，和执行条、输入框同一条右边（走查第 70、73 条），不再比整行窄一截
      expect(Math.abs(g.turnRight - g.rowRight), `${width} 成员正文贴整行右边`).toBeLessThanOrEqual(
        2,
      );
      expect(g.userRight, `${width} 你的话不比成员靠左`).toBeGreaterThanOrEqual(g.turnRight - 1);
      expect(g.userLeft, `${width} 你的话不顶到左边`).toBeGreaterThan(g.turnLeft + 20);
      // 成员正文一行最多约 60 字（阅读宽度 40 字的 1.5 倍，整行最宽在这里收住）；窗口够宽时不少于 35 字
      expect(g.turnChars, `${width} 每行字数上限`).toBeLessThanOrEqual(61);
      if (width >= 1440) expect(g.turnChars, `${width} 每行字数下限`).toBeGreaterThanOrEqual(35);
      if (width === 2048) {
        expect(g.layout).toBe('wide');
        // 宽屏两边空白各不超过 200：多出来的给了两边栏和整行
        expect(g.rowLeft - g.flowLeft, '2048 左边空白').toBeLessThanOrEqual(200);
        expect(g.flowRight - g.rowRight, '2048 右边空白').toBeLessThanOrEqual(200);
      }
    }
  } finally {
    await electronApp.close();
  }
});
