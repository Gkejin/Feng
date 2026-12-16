// 覆盖：plugins/groups/client/ui plugins/groups/server plugins/dispatch/server
import { expect, test, type Page } from '@playwright/test';
import { launchApp } from './helpers/appWindow';
import { currentSessionRow, groups, sessionList, sessionRow } from './helpers/chat';

/**
 * 左栏会话模型（界面架构重整，走查 13、14、15、30、69、72、95）：没有小组这一层，左栏直接列会话。
 * 主会话在上，侧边会话挂在分出它的那条下面；派出会话单独一组、能按执行者筛，谁派的、属于哪个主会话写在悬停提示里；
 * 搜索的消息命中带前后文、命中词加粗、会话标题和第几条，已归档的标出来，点了跳到那条消息。
 * 全程只用 M5 假成员。
 */

const FAKE = { id: 'fake-member', label: '假成员（M5）' };

async function dispatch(page: Page, payload: Record<string, unknown>): Promise<void> {
  await page.evaluate(async (body) => {
    await (
      window as unknown as {
        fengApp: { dispatchCommand(payload: Record<string, unknown>): Promise<unknown> };
      }
    ).fengApp.dispatchCommand(body);
  }, payload);
}

async function ready(page: Page): Promise<void> {
  await expect(page.locator('.statusbar[data-connection="已连接"]')).toBeVisible();
  await page.setViewportSize({ width: 1440, height: 900 });
}

test('左栏会话模型：主会话在上、侧边会话挂在原会话下、派出会话单独一组按执行者筛、悬停提示不用系统小条', async () => {
  test.setTimeout(180_000);
  const { electronApp, page } = await launchApp();
  try {
    await ready(page);
    await groups(page, {
      op: 'createGroup',
      id: 'g-side',
      name: '会话模型',
      members: [FAKE, { id: 'fake', label: FAKE.label }],
    });
    await groups(page, { op: 'switchGroup', groupId: 'g-side' });
    await groups(page, {
      op: 'createSession',
      id: 's-main',
      groupId: 'g-side',
      appTitle: '整理发布说明',
    });
    await groups(page, {
      op: 'message',
      id: 'm-main-1',
      sessionId: 's-main',
      groupId: 'g-side',
      memberId: 'user',
      role: 'user',
      text: '先把发布说明列个提纲',
      at: Date.now(),
      seq: 1,
    });
    // 侧边会话：从主会话分出去一段（mode: 'side'，和界面上「旁问」开侧边会话同一条命令），挂在它下面、往里缩一格。
    // 不带 mode 的是普通分叉，那是一条新的主会话，不往里缩。
    await groups(page, {
      op: 'forkSession',
      id: 's-fork',
      sessionId: 's-main',
      title: '旁支问题',
      mode: 'side',
    });
    const list = sessionList(page);
    const fork = list.locator('li[data-session-id="s-fork"]');
    await expect(fork.locator('.session-row')).toHaveClass(/is-nested/u);
    const order = await list
      .locator('li[data-session-id]')
      .evaluateAll((items) => items.map((item) => item.getAttribute('data-session-id')));
    expect(order.indexOf('s-fork')).toBe(order.indexOf('s-main') + 1);
    // 会话行带执行者头像（官方图标，读屏跳过）。
    await expect(list.locator('li[data-session-id="s-main"] .session-avatar')).toHaveCount(1);

    // 派出会话：派活接手开出的会话标成派出，不进上面的会话列表，单独一组、默认收着。
    await dispatch(page, {
      op: 'queue',
      taskId: 'side-task',
      title: '核对发布说明',
      groupId: 'g-side',
      groupName: '会话模型',
      memberIds: ['fake-member', 'fake'],
      sessionIds: ['s-main'],
      text: '核对一下。',
    });
    await dispatch(page, {
      op: 'handoff',
      taskId: 'side-task',
      title: '核对发布说明',
      memberId: 'fake',
      sessionId: 's-disp-1',
    });
    await dispatch(page, {
      op: 'handoff',
      taskId: 'side-task',
      title: '再核对一遍发布说明',
      memberId: 'fake-member',
      sessionId: 's-disp-2',
    });
    const dispatched = page.getByRole('region', { name: '派出会话' });
    const fold = dispatched.getByRole('button', { name: '派出会话 · 2 个' });
    await expect(fold).toHaveAttribute('aria-expanded', 'false');
    await expect(list.locator('li[data-session-id="s-disp-1"]')).toHaveCount(0);
    await fold.click();
    const rows = dispatched.locator('li[data-session-id]');
    await expect(rows).toHaveCount(2);

    // 按执行者筛：点一个头像只看这位执行的，再点取消。
    const filter = dispatched.getByRole('group', { name: '按执行者筛' });
    const chip = filter.locator('.executor-chip[data-member-id="fake"]');
    await chip.click();
    await expect(chip).toHaveAttribute('aria-pressed', 'true');
    await expect(rows).toHaveCount(1);
    await expect(dispatched.locator('li[data-session-id="s-disp-1"]')).toHaveCount(1);
    await chip.click();
    await expect(chip).toHaveAttribute('aria-pressed', 'false');
    await expect(rows).toHaveCount(2);

    // 悬停提示：和界面一致的提示（不是系统 title 小条），读屏经 aria-describedby 念到，写全名和执行者。
    const row = dispatched.locator('li[data-session-id="s-disp-1"] .session-item');
    await expect(row).not.toHaveAttribute('title', /.+/u);
    const tipId = await row.getAttribute('aria-describedby');
    expect(tipId).toBeTruthy();
    await row.hover();
    const tip = page.locator(`[id="${tipId ?? ''}"]`);
    await expect(tip).toBeVisible();
    await expect(tip).toHaveAttribute('role', 'tooltip');
    await expect(tip).toContainText(`执行：${FAKE.label}`);
    await page.mouse.move(-1, -1);
    await expect(tip).toBeHidden();

    // 界面上统一叫「主会话」，左栏不出现「管家」「主助手」。
    await expect(page.locator('.side-scroll')).not.toContainText(/管家|主助手/u);
  } finally {
    await electronApp.close();
  }
});

test('左栏搜索：消息命中带前后文和加粗的命中词，写会话标题和第几条，已归档的标出来，点了跳到那条', async () => {
  test.setTimeout(120_000);
  const { electronApp, page } = await launchApp();
  try {
    await ready(page);
    await groups(page, { op: 'createGroup', id: 'g-search', name: '搜索', members: [FAKE] });
    await groups(page, { op: 'switchGroup', groupId: 'g-search' });
    const now = Date.now();
    await groups(page, {
      op: 'createSession',
      id: 's-week',
      groupId: 'g-search',
      appTitle: '周报对话',
    });
    await groups(page, {
      op: 'message',
      id: 'm-week-1',
      sessionId: 's-week',
      groupId: 'g-search',
      memberId: 'user',
      role: 'user',
      text: '先把这周的周报格式定下来',
      at: now - 60_000,
      seq: 1,
    });
    await groups(page, {
      op: 'createSession',
      id: 's-old',
      groupId: 'g-search',
      appTitle: '旧需求',
    });
    await groups(page, {
      op: 'message',
      id: 'm-old-1',
      sessionId: 's-old',
      groupId: 'g-search',
      memberId: 'user',
      role: 'user',
      text: '上个月的周报不用再发了',
      at: now - 30_000,
      seq: 1,
    });
    await groups(page, { op: 'archiveSession', sessionId: 's-old' });
    // 先停在别的会话上，点命中才看得出跳过去了。
    await sessionRow(page, '周报对话').click();
    await groups(page, {
      op: 'createSession',
      id: 's-other',
      groupId: 'g-search',
      appTitle: '别的事',
    });
    await sessionRow(page, '别的事').click();
    await expect(currentSessionRow(page)).toContainText('别的事');

    const search = page.getByRole('searchbox', { name: '搜索会话和消息' });
    await search.fill('周报');
    const hits = page.getByRole('list', { name: '消息的搜索结果' });
    const live = hits.locator('.message-match').filter({ hasText: '这周的' });
    const archived = hits.locator('.message-match[data-archived="true"]');
    await expect(live).toHaveCount(1);
    await expect(live.locator('.hit')).toHaveText('周报');
    await expect(live.locator('.message-match-where')).toContainText('周报对话');
    await expect(live.locator('.message-match-where')).toContainText('第 1 条');
    await expect(archived.locator('.message-match-where')).toContainText('已归档');
    await expect(archived.locator('.message-match-where')).toContainText('旧需求');

    await live.click();
    await expect(search).toHaveValue('');
    await expect(currentSessionRow(page)).toContainText('周报对话');
    await expect(
      page.locator('[data-entry="user"]').filter({ hasText: '先把这周的周报格式定下来' }),
    ).toBeVisible();

    // 没找到时说没找到，不是空白。
    await search.fill('没有这个词');
    await expect(page.getByText('没找到含「没有这个词」的会话或消息，换个词试试')).toBeVisible();
  } finally {
    await electronApp.close();
  }
});
