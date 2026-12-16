// 覆盖：plugins/dispatch apps/ui/src/components/status
import { expect, test, type Page } from '@playwright/test';
import { SHOT_WIDTHS, THEMES } from './helpers/appWindow';
import { captureShot, launchShotApp, prepareShotFrame, shotOutputDir } from './helpers/shotFixture';

type ShotWindow = Window & {
  fengApp: Window['fengApp'] & {
    groupsCommand(payload: Record<string, unknown>): Promise<unknown>;
  };
};

/** 成员多、话题长：副行三段都吃紧，最要紧的状态段仍要整段留着。 */
const HEADER_MEMBERS = [
  { id: '陈明远', label: '陈明远（主脑）' },
  { id: '林晓雨', label: '林晓雨（执行成员）' },
  { id: '周文博', label: '周文博（执行成员）' },
  { id: '赵一凡', label: '赵一凡（审阅成员）' },
  { id: '孙可欣', label: '孙可欣（观察成员）' },
  { id: '吴桐', label: '吴桐（执行成员）' },
];
const LONG_TOPIC = '把这次文档站重构里导航字段和路由相关的几处一起核对完再回我';
const GROUP_ID = 'g-header-shot';
const SESSION_ID = 's-header-long-topic';

async function command(page: Page, payload: Record<string, unknown>): Promise<void> {
  await page.evaluate(async (data) => {
    await (window as unknown as ShotWindow).fengApp.groupsCommand(data);
  }, payload);
}

test('截图：群聊页头副行 · 群名底下一行 / 状态不截 / 成员收短 / 话题整段 · 浅深两色 · 1280 与 1024', async () => {
  test.setTimeout(300_000);
  const shotDir = await shotOutputDir('群聊页头');
  const { electronApp, page } = await launchShotApp();
  try {
    await expect(page.locator('.statusbar[data-connection="已连接"]')).toBeVisible();

    await command(page, {
      op: 'createGroup',
      id: GROUP_ID,
      name: '文档站重构',
      members: HEADER_MEMBERS.map((member) => ({ id: member.id, label: member.label })),
    });
    // 当前群已经是自动建的「主对话」，新建的群要切过去才看得到。
    await command(page, { op: 'switchGroup', groupId: GROUP_ID });
    await command(page, {
      op: 'createSession',
      id: SESSION_ID,
      groupId: GROUP_ID,
      appTitle: LONG_TOPIC,
    });
    // 原来的「小组设置」只剩成员名单和换头像还有用，挪成「会话成员」，对着正看着的会话；不再有角色勾选。
    await page.locator('.session-item').filter({ hasText: LONG_TOPIC }).dispatchEvent('click');
    await page.getByRole('button', { name: '会话成员' }).click();
    const settings = page.getByRole('dialog', { name: /^会话成员/u });
    await expect(settings).toBeVisible();
    await expect(settings.getByRole('checkbox')).toHaveCount(0);
    await expect(
      settings.getByRole('list', { name: '会话成员' }).locator('.person-name').first(),
    ).toContainText(HEADER_MEMBERS[0]?.id ?? '');
    await settings.getByRole('button', { name: '关上' }).click();
    await expect(settings).toBeHidden();
    // 说一句危险的话让成员停在等批准，状态「1 个在回话」稳定停住，四档拍的是同一刻。
    await command(page, {
      op: 'send',
      sessionId: SESSION_ID,
      memberIds: [HEADER_MEMBERS[0]?.id ?? ''],
      text: 'o2-danger',
    });

    for (const theme of THEMES) {
      for (const width of SHOT_WIDTHS) {
        await page.locator('.session-item').filter({ hasText: LONG_TOPIC }).dispatchEvent('click');
        await expect(page.locator('.sheet-title')).toHaveText('文档站重构');

        // 本次修复：副行挪到群名底下一行，占满左侧整行宽（比原来同行时的 316px 宽）。
        const titleBox = await page.locator('.sheet-title').boundingBox();
        const metaBox = await page.locator('.sheet-meta').boundingBox();
        expect(titleBox).not.toBeNull();
        expect(metaBox).not.toBeNull();
        expect(metaBox!.y).toBeGreaterThanOrEqual(titleBox!.y + titleBox!.height - 1);
        // 右边工具栏多了「步骤」两个字，副行实测 331；300 以上就放得下群名底下那一行。
        expect(metaBox!.width).toBeGreaterThan(300);

        // 三段齐全时两处「 · 」分隔；量宽的隐藏副本和副行同字号，收不收成员名才判得准。
        await expect(page.locator('.sheet-meta .meta-sep')).toHaveText([' · ', ' · ']);
        const fonts = await page.evaluate(() =>
          ['.sheet-meta', '.sheet-meta-measure'].map((selector) => {
            const node = document.querySelector(selector);
            return node === null ? '' : getComputedStyle(node).fontSize;
          }),
        );
        expect(fonts[1]).toBe(fonts[0]);

        // 状态段整段显示、不截：断言排出来的文字，不只看样式。
        const status = page.locator('.meta-status');
        await expect(status).toHaveText('1 个在回话');
        await expect(status).toHaveCSS('white-space', 'nowrap');
        expect(await status.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true);

        // 成员段收成「第一位等 N 人」；话题段单行省略、全文进悬停提示。
        await expect(page.locator('.meta-members')).toHaveText(
          `${HEADER_MEMBERS[0]?.label ?? ''}等 ${HEADER_MEMBERS.length} 人`,
        );
        await expect(page.locator('.meta-topic')).toHaveAttribute('title', LONG_TOPIC);
        const topicLines = await page
          .locator('.meta-topic')
          .evaluate((el) => el.getClientRects().length);
        expect(topicLines).toBe(1);

        // 状态段不贴按钮组：按规格留 --space-4（16px），量实际排出来的间距。
        const gap = await page.evaluate(() => {
          const live = document.querySelector('.meta-status');
          const actions = document.querySelector('.sheet-head-actions');
          if (live === null || actions === null) return -1;
          return actions.getBoundingClientRect().left - live.getBoundingClientRect().right;
        });
        expect(gap).toBeGreaterThanOrEqual(15.5);

        await prepareShotFrame({ electronApp, page, theme, width });
        await captureShot({ page, dir: shotDir, subject: '群聊页头副行', theme, width });
      }
    }
  } finally {
    await electronApp.close();
  }
});
