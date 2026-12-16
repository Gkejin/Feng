// 覆盖：plugins/dispatch apps/ui/src/components/inbox
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import {
  launchApp,
  prepareShot,
  setWindowWidth,
  THEMES,
  SHOT_WIDTHS,
  shotFileName,
  shotOutputDir,
} from './helpers/appWindow';

const FAKE = { id: 'fake-member', label: '假成员（M5）' };
/** 截图里出现的成员都登记显示名：没登记的会露内部编号，或写成「未知成员」。 */
const SHOT_MEMBERS = [FAKE, { id: 'claude-code', label: 'Claude Code' }];

type PAWindow = Window & {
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
    async ({ op: name, payload: body }) => {
      await (window as unknown as PAWindow).fengApp.groupsCommand({ op: name, ...body });
    },
    { op, payload },
  );
}

async function inject(page: Page, type: string, payload: Record<string, unknown>): Promise<void> {
  await page.evaluate(
    (detail) => {
      window.dispatchEvent(new CustomEvent('s25-test-event', { detail }));
    },
    { type, payload },
  );
}

async function timelineState(page: Page, state: string): Promise<void> {
  await page.evaluate((value) => {
    window.dispatchEvent(new CustomEvent('s25-timeline-test', { detail: { state: value } }));
  }, state);
}

async function stateFocus(page: Page, sessionId: string, itemId: string): Promise<void> {
  await page.evaluate(
    (detail) => window.dispatchEvent(new CustomEvent('s25-timeline-test', { detail })),
    { state: 'focus', sessionId, itemId },
  );
}

async function openUsage(page: Page): Promise<void> {
  await page.locator('[data-kind="usage-trigger"]').click();
  await expect(page.locator('[data-kind="usage-popover"]')).toBeVisible();
}

test('S25 假成员发数：百分比和金额与事件一致，不出现 0%', async () => {
  const { electronApp, page } = await launchApp();
  try {
    await inject(page, 'usage/updated', {
      memberId: 'fake-member',
      used: 45000,
      size: 200000,
      cost: { amount: 0.12, currency: 'CNY' },
      at: Date.now(),
    });
    await openUsage(page);
    // 右栏「对话容量」组也渲染同一张卡（8be72dc、a8fbe78），这里只看弹层里那份
    const card = page.locator(
      '[data-kind="usage-popover"] [data-kind="usage-card"][data-member="fake-member"]',
    );
    await expect(card.locator('[data-kind="context-value"]')).toHaveText('对话容量 22%');
    await expect(card.locator('[data-kind="context-hint"]').first()).toContainText('20 万');
    await expect(card.locator('[data-kind="cost"]')).toHaveText('花费 ¥0.12');
    await expect(page.locator('[data-kind="usage-popover"]')).not.toContainText('0%');
  } finally {
    await electronApp.close();
  }
});

test('S25 真成员：写明没报对话容量，压缩次数随事件增长', async () => {
  const { electronApp, page } = await launchApp();
  try {
    await inject(page, 'usage/updated', { memberId: 'claude-code', noUsage: true });
    await openUsage(page);
    const card = page.locator(
      '[data-kind="usage-popover"] [data-kind="usage-card"][data-member="claude-code"]',
    );
    await expect(card).toContainText('没报对话容量');
    await expect(card).not.toContainText('0%');
    await inject(page, 'context/compacted', {
      memberId: 'claude-code',
      compactionId: 'c1',
      at: Date.now(),
    });
    await inject(page, 'context/compacted', {
      memberId: 'claude-code',
      compactionId: 'c2',
      at: Date.now(),
    });
    await expect(card.locator('[data-kind="compact-count"]')).toHaveText('2 次压缩');
    await page.locator('[data-kind="usage-trigger"]').click();
  } finally {
    await electronApp.close();
  }
});

test('S25 一键跳转：落到目标、返回原处、目标没了要说清', async () => {
  const { electronApp, page } = await launchApp();
  try {
    await groups(page, 'createGroup', { id: 'g-s25', name: '跳转群' });
    await groups(page, 'createSession', { id: 's-s25', appTitle: '跳转对话' });
    // 消息要多到一屏放不下、目标在中间，才看得出落点滚没滚过去（12 条短消息在 800 高的窗口里一屏就放下了）
    for (let i = 0; i < 24; i += 1) {
      await groups(page, 'message', {
        id: 'm-s25-' + i,
        sessionId: 's-s25',
        text: '第' + i + '条',
        at: 1000 + i,
        seq: i,
      });
    }
    await groups(page, 'switchGroup', { groupId: 'g-s25' });
    await inject(page, 'groups/state', {
      state: {
        groups: [{ id: 'g-s25', name: '跳转群' }],
        availableMembers: [],
        inbox: [
          {
            id: 'i-s25',
            sessionId: 's-s25',
            groupId: 'g-s25',
            memberId: 'fake-member',
            kind: 'waiting_reply',
            reason: 'waiting_approval',
            message: '等批准',
            at: Date.now(),
          },
        ],
      },
    });
    await page.locator('[data-kind="inbox-trigger"]').click();
    await expect(page.locator('[data-kind="inbox-item"]')).toHaveCount(1);
    await page.locator('[data-kind="inbox-item"]').click();
    await stateFocus(page, 's-s25', 'm-s25-12');
    await expect(page.locator('.flow-row.is-revealed')).toBeInViewport();
    const landing = await page.locator('.flow').evaluate((el) => ({
      top: el.scrollTop,
      scroll: el.scrollHeight,
      client: el.clientHeight,
    }));
    expect(landing.top, `落点要滚过去：${JSON.stringify(landing)}`).toBeGreaterThan(0);
    await inject(page, 'groups/state', {
      state: {
        groups: [{ id: 'g-s25', name: '跳转群' }],
        availableMembers: [],
        inbox: [
          {
            id: 'i-missing',
            sessionId: 's-s25',
            groupId: 'g-s25',
            memberId: 'fake-member',
            kind: 'new_reply',
            reason: 'message',
            message: '早就被压掉了',
            at: Date.now(),
          },
        ],
      },
    });
    await page.locator('[data-kind="inbox-trigger"]').click();
    await page.getByRole('tab', { name: /新回复/ }).click();
    await stateFocus(page, 's-s25', 'not-in-timeline');
    await expect(page.locator('[data-kind="message-missing"]')).toContainText('这条消息已不在了');
  } finally {
    await electronApp.close();
  }
});

test('S25 时间线各状态截图：浅深两色 × 1280/1024', async () => {
  test.setTimeout(420_000);
  const shotDir = shotOutputDir();
  const { electronApp, page } = await launchApp();
  try {
    await groups(page, 'createGroup', { id: 'g-shot', name: '截图群', members: SHOT_MEMBERS });
    // createGroup 不切当前群，createSession 不写 groupId 会落进当前群：首次打开自动建了「主对话」（aa3ea8c），
    // 当前群已经不是刚建的截图群，这里点名写 groupId，侧栏切到截图群才看得到这两个对话
    await groups(page, 'createSession', {
      id: 's-shot',
      groupId: 'g-shot',
      appTitle: '截图对话',
    });
    await groups(page, 'switchGroup', { groupId: 'g-shot' });
    await groups(page, 'message', {
      id: 'shot-1',
      sessionId: 's-shot',
      text: '截图用的一句话',
      at: 2000,
      seq: 1,
    });
    await groups(page, 'message', {
      id: 'shot-2',
      sessionId: 's-shot',
      text: '第二条',
      at: 2500,
      seq: 2,
    });
    for (let i = 3; i < 36; i += 1) {
      await groups(page, 'message', {
        id: 'shot-' + i,
        sessionId: 's-shot',
        text: '历史消息' + i,
        at: 2500 + i,
        seq: i,
      });
    }
    // 长消息只加一条：每轮主题、宽度都加会越拍越多，浅深两张对不上
    await groups(page, 'message', {
      id: 'shot-long',
      sessionId: 's-shot',
      text: Array.from({ length: 12 }, (_, i) => '第' + i + '行很长很长的内容').join('\n'),
      at: 3000,
      seq: 3,
    });
    await groups(page, 'createSession', { id: 's-end', groupId: 'g-shot', appTitle: '只有一条' });
    await groups(page, 'message', {
      id: 'shot-end',
      sessionId: 's-end',
      text: '只有一条消息',
      at: 4000,
      seq: 99,
    });
    // 界面看着消息一条条进来时都收下了，不该出「往上翻」；重开页面才是带着历史打开：先只拿最近 30 条。
    // 「往上翻」那行在内容顶上，一翻到顶就开始往前要、改成「正在往前翻…」，停不住：只查有这行，不拍
    const longSession = page.locator('.session-item').filter({ hasText: '截图对话' }).first();
    await longSession.click();
    await expect(page.locator('.flow .entry').first()).toBeVisible();
    await expect(page.locator('.flow-older')).toHaveCount(0);
    await page.reload();
    await expect(page.locator('.statusbar[data-connection="已连接"]')).toBeVisible();
    await groups(page, 'switchGroup', { groupId: 'g-shot' });
    await longSession.click();
    await expect(page.locator('.flow-older')).toContainText('往上翻');
    const states: readonly string[] = [
      'skeleton',
      'empty-primary',
      'older-error',
      'older-end',
      'new-capsule',
      'draft',
      'folded',
      'unread',
    ];
    for (const theme of THEMES) {
      for (const width of SHOT_WIDTHS) {
        await setWindowWidth(electronApp, width);
        for (const state of states) {
          // 先定主题和宽度再摆状态：改尺寸会触发滚动，把新消息胶囊、加载失败横幅这类状态冲掉
          await prepareShot({ electronApp, page, theme, width });
          await timelineState(page, 'clear');
          await groups(page, 'switchGroup', { groupId: 'g-shot' });
          if (state !== 'skeleton' && state !== 'empty-primary') {
            // 顶上的提示和横幅跟着内容滚，长对话里看不到：这两种挑一屏放得下的对话
            const sessionLabel =
              state === 'older-end' || state === 'older-error' ? '只有一条' : '截图对话';
            await page.locator('.session-item').filter({ hasText: sessionLabel }).first().click();
          }
          if (state === 'skeleton' || state === 'empty-primary') await timelineState(page, state);
          await page.locator('.composer-field').fill('');
          if (state === 'older-error') await timelineState(page, 'older-error');

          if (state === 'draft') await page.locator('.composer-field').fill('还没发出去的草稿');
          if (state === 'unread') {
            await inject(page, 'groups/state', {
              state: {
                groups: [{ id: 'g-shot', name: '截图群' }],
                availableMembers: SHOT_MEMBERS,
                inbox: [
                  {
                    id: 'shot-inbox',
                    sessionId: 's-shot',
                    groupId: 'g-shot',
                    memberId: 'fake-member',
                    kind: 'waiting_reply',
                    reason: 'waiting_approval',
                    message: '等批准',
                    at: Date.now(),
                  },
                ],
              },
            });
            await page.locator('[data-kind="inbox-trigger"]').click();
          } else {
            await page.keyboard.press('Escape');
          }
          if (state === 'skeleton') {
            await expect(page.locator('.flow-skeleton').first()).toBeVisible({ timeout: 5000 });
          } else if (state === 'empty-primary') {
            await expect(page.locator('[data-kind="empty-primary"]')).toBeVisible();
          } else {
            await expect(page.locator('.flow .entry').first()).toBeVisible({ timeout: 5000 });
          }
          if (state === 'older-end') {
            // 只有一条消息、从没往前翻过时，顶上不该出现「已经到最早的了」。
            await expect(page.locator('.flow-older')).toHaveCount(0);
            await timelineState(page, 'older-end');
          }
          // 翻到头不再常挂「已经到最早的消息了」（走查第 8 条）
          if (state === 'older-end') await expect(page.locator('.flow-older')).toHaveCount(0);
          if (state === 'older-error')
            await expect(page.locator('[data-kind="older-banner"]')).toBeVisible();
          if (state === 'new-capsule') {
            // 「回到最新」只在往上翻着时出（走查第 68 条）：先离开底部（离底超过 80 不算贴底，离顶超过 240 不往前要），再来新内容
            // 打开对话时会滚到最新，落定前往上翻会被拉回底部：先等它到底，翻上去确认停住了再摆
            const flow = page.getByRole('log', { name: '对话消息' });
            const fromBottom = (): Promise<number> =>
              flow.evaluate(
                (element) => element.scrollHeight - element.scrollTop - element.clientHeight,
              );
            await expect.poll(fromBottom).toBeLessThan(80);
            // 量行高时列表还会再挪几下、把人拉回底部（贴底就收胶囊）：整段重试到摆稳为止
            await expect(async () => {
              await flow.evaluate((element) => {
                element.scrollTop = Math.max(
                  280,
                  element.scrollHeight - element.clientHeight - 200,
                );
              });
              await page.waitForTimeout(300);
              expect(await fromBottom()).toBeGreaterThan(80);
              await timelineState(page, 'new-capsule');
              await expect(page.locator('[data-kind="jump-latest"]')).toBeInViewport({
                timeout: 1000,
              });
            }).toPass({ timeout: 20_000 });
            // 往上翻着停住，过两三秒也不被拉回底部（走查第 68 条）
            await page.waitForTimeout(2500);
            expect(await fromBottom()).toBeGreaterThan(80);
          }
          if (state === 'folded') await expect(page.locator('.entry-fold').first()).toBeVisible();
          if (state === 'unread')
            await expect(page.locator('[data-kind="inbox-popover"]')).toBeVisible();
          await page.mouse.move(-1, -1);
          const file = join(shotDir, shotFileName('时间线-' + state, theme, width));
          await page.screenshot({ path: file });
        }
      }
    }
  } finally {
    await electronApp.close();
  }
});

test('S25 通知与用量卡三态截图：浅深两色 × 1440/1024', async () => {
  test.setTimeout(420_000);
  const shotDir = shotOutputDir();
  const { electronApp, page } = await launchApp();
  try {
    // 先真建群和对话：只往通知里灌状态的话，中栏背景是「主对话」空态（6 条示例）
    await groups(page, 'createGroup', { id: 'g-shot', name: '截图群', members: SHOT_MEMBERS });
    await groups(page, 'createSession', { id: 's-shot', appTitle: '截图对话' });
    await groups(page, 'switchGroup', { groupId: 'g-shot' });
    await groups(page, 'message', {
      id: 'shot-1',
      sessionId: 's-shot',
      text: '先把导航字段改名',
      at: 2000,
      seq: 1,
    });
    // Claude Code 没报数这一条先放好：放在「不可用」那步的话，之后几轮主题、宽度的「有值」「估算」才多出它
    await inject(page, 'usage/updated', { memberId: 'claude-code', noUsage: true });
    for (const theme of THEMES) {
      for (const width of SHOT_WIDTHS) {
        await setWindowWidth(electronApp, width);
        await prepareShot({ electronApp, page, theme, width });
        await inject(page, 'groups/state', {
          state: {
            groups: [{ id: 'g-shot', name: '截图群' }],
            availableMembers: SHOT_MEMBERS,
            inbox: [
              {
                id: 'shot-i1',
                sessionId: 's-shot',
                groupId: 'g-shot',
                memberId: 'fake-member',
                kind: 'waiting_reply',
                reason: 'waiting_approval',
                message: '等批准',
                at: Date.now(),
              },
              {
                id: 'shot-i2',
                sessionId: 's-shot',
                groupId: 'g-shot',
                memberId: 'fake-member',
                kind: 'new_reply',
                reason: 'message',
                message: '写好了：改完导航字段',
                at: Date.now(),
              },
              {
                id: 'shot-i3',
                sessionId: 's-shot',
                groupId: 'g-shot',
                memberId: 'fake-member',
                kind: 'progress',
                reason: 'completed',
                message: '做完三处',
                at: Date.now(),
              },
            ],
          },
        });
        await page.locator('[data-kind="inbox-trigger"]').click();
        await expect(page.locator('[data-kind="inbox-item"]').first()).toBeVisible();
        await page.mouse.move(-1, -1);
        await page.screenshot({
          path: join(shotDir, shotFileName('通知-等你回复', theme, width)),
        });
        await page.getByRole('tab', { name: /新回复/ }).click();
        await expect(page.locator('[data-kind="inbox-item"]').first()).toContainText('写好了');
        await page.screenshot({
          path: join(shotDir, shotFileName('通知-新回复', theme, width)),
        });
        await page.getByRole('tab', { name: /进展/ }).click();
        await expect(page.locator('[data-kind="inbox-item"]').first()).toContainText('做完了');
        await page.screenshot({ path: join(shotDir, shotFileName('通知-进展', theme, width)) });
        await page.keyboard.press('Escape');
        const states: readonly string[] = ['有值', '估算', '不可用'];
        for (const state of states) {
          await inject(page, 'groups/state', {
            state: {
              groups: [{ id: 'g-shot', name: '截图群' }],
              availableMembers: SHOT_MEMBERS,
              inbox: [],
              usage: {
                byMember:
                  state === '有值'
                    ? { 'fake-member': { used: 170000, size: 200000, cost: 1.23 } }
                    : state === '估算'
                      ? {
                          'fake-member': { used: 31000, size: 100000, cost: null, estimated: true },
                        }
                      : {},
                context: [],
              },
            },
          });
          // 「不可用」换一个成员：同一个成员报过数，再标没报也还显示上一次的数
          if (state === '不可用')
            await inject(page, 'usage/updated', { memberId: 'claude-code', noUsage: true });
          await page.locator('[data-kind="usage-trigger"]').click();
          await expect(page.locator('[data-kind="usage-popover"]')).toBeVisible();
          await page.mouse.move(-1, -1);
          await page.screenshot({
            path: join(shotDir, shotFileName('用量卡-' + state, theme, width)),
          });
          await page.locator('[data-kind="usage-trigger"]').click();
        }
      }
    }
  } finally {
    await electronApp.close();
  }
});

test('S25 通知页签：点哪个显示哪栏', async () => {
  const { electronApp, page } = await launchApp();
  try {
    await inject(page, 'groups/state', {
      state: {
        groups: [{ id: 'g-tab', name: '页签群' }],
        availableMembers: [],
        inbox: [
          {
            id: 't1',
            sessionId: 's-tab',
            groupId: 'g-tab',
            memberId: 'fake-member',
            kind: 'waiting_reply',
            reason: 'waiting_approval',
            message: '等你批',
            at: Date.now(),
          },
          {
            id: 't2',
            sessionId: 's-tab',
            groupId: 'g-tab',
            memberId: 'fake-member',
            kind: 'new_reply',
            reason: 'message',
            message: '新回复内容',
            at: Date.now(),
          },
          {
            id: 't3',
            sessionId: 's-tab',
            groupId: 'g-tab',
            memberId: 'fake-member',
            kind: 'progress',
            reason: 'completed',
            message: '做完了事情',
            at: Date.now(),
          },
        ],
      },
    });
    await page.locator('[data-kind="inbox-trigger"]').click();
    await expect(page.locator('[data-kind="inbox-item"]').first()).toContainText('等你批');
    await page.getByRole('tab', { name: /新回复/ }).click();
    await expect(page.locator('[data-kind="inbox-item"]').first()).toContainText('新回复内容');
    await expect(page.locator('[data-kind="inbox-popover"]')).not.toContainText('等你批');
    await page.getByRole('tab', { name: /进展/ }).click();
    await expect(page.locator('[data-kind="inbox-item"]').first()).toContainText('做完了');
    await expect(page.locator('[data-kind="inbox-popover"]')).not.toContainText('新回复内容');
    await page.getByRole('tab', { name: /等你回复/ }).click();
    await expect(page.locator('[data-kind="inbox-item"]').first()).toContainText('等你批');
  } finally {
    await electronApp.close();
  }
});

test('S25 通知文案：空栏说清何时有内容、撤回、读屏名带对象、跨天带日期', async () => {
  const shotDir = shotOutputDir();
  const { electronApp, page } = await launchApp();
  try {
    await expect(page.locator('.statusbar[data-connection="已连接"]')).toBeVisible();
    // 两天前的一件事：跨天的时间要带日期，当天才只写几点几分
    const at = Date.now() - 2 * 24 * 60 * 60 * 1000;
    const day = new Date(at);
    const clock =
      String(day.getHours()).padStart(2, '0') + ':' + String(day.getMinutes()).padStart(2, '0');
    await inject(page, 'groups/state', {
      state: {
        groups: [{ id: 'g-copy', name: '文案群' }],
        availableMembers: [{ id: 'fake-member', label: '假成员' }],
        inbox: [
          {
            id: 'c1',
            sessionId: 's-copy',
            groupId: 'g-copy',
            memberId: 'fake-member',
            kind: 'waiting_reply',
            reason: 'waiting_approval',
            message: '等你批',
            at,
          },
        ],
      },
    });
    await page.locator('[data-kind="inbox-trigger"]').click();
    const item = page.locator('[data-kind="inbox-item"]').first();
    // 全软件同一种写法（whenText）：今年的写「12 月 13 日 09:05」，往年的带年份不带钟点。
    await expect(item.locator('time')).toHaveText(
      day.getFullYear() === new Date().getFullYear()
        ? `${day.getMonth() + 1} 月 ${day.getDate()} 日 ${clock}`
        : `${day.getFullYear()} 年 ${day.getMonth() + 1} 月 ${day.getDate()} 日`,
    );
    // 「看过了」的读屏名带上成员和小组，盲人不用猜点的是哪一条
    await expect(item.getByRole('button', { name: /^看过了/ })).toHaveAttribute(
      'aria-label',
      '看过了（假成员 · 文案群）',
    );
    await item.getByRole('button', { name: /^看过了/ }).click();
    await expect(page.locator('[data-kind="inbox-item"]')).toHaveCount(0);
    // 标过看过就有撤销条，条上写「撤回」
    await expect(page.getByRole('button', { name: '撤回' })).toBeVisible();
    await page.getByRole('button', { name: '撤回' }).click();
    await expect(page.locator('[data-kind="inbox-item"]')).toHaveCount(1);
    await expect(page.getByRole('button', { name: '撤回' })).toHaveCount(0);
    // 空栏说清什么时候会有内容，这时「这一栏都看过了」不能点
    const empty = page.locator('.inbox-empty');
    await page.getByRole('tab', { name: /新回复/ }).click();
    await expect(empty).toHaveText('没有新回复。成员发出新消息后会出现在这里');
    await expect(page.getByRole('button', { name: '这一栏都看过了' })).toBeDisabled();
    await page.getByRole('tab', { name: /进展/ }).click();
    await expect(empty).toHaveText('没有新的进展。成员做完或停下手头的事时会出现在这里');
    await expect(page.getByRole('button', { name: '这一栏都看过了' })).toBeDisabled();
    // 回到这栏，「这一栏都看过了」有条目时能点，点完栏空了写清什么时候会有内容
    await page.getByRole('tab', { name: /等你回复/ }).click();
    const clearTab = page.getByRole('button', { name: '这一栏都看过了' });
    await expect(clearTab).toBeEnabled();
    await clearTab.click();
    await expect(empty).toHaveText('没有等你回复的事。成员问你问题时会出现在这里');
    await expect(clearTab).toBeDisabled();
    // 空栏截图：重载后通知里一件都没有，脚下也不挂「撤回」，浅深两色各拍一张 1440 宽的
    await page.reload();
    await expect(page.locator('.statusbar[data-connection="已连接"]')).toBeVisible();
    await setWindowWidth(electronApp, 1440);
    for (const theme of THEMES) {
      await prepareShot({ electronApp, page, theme, width: 1440 });
      await page.locator('[data-kind="inbox-trigger"]').click();
      await expect(page.locator('[data-kind="inbox-popover"]')).toBeVisible();
      await expect(empty).toHaveText('没有等你回复的事。成员问你问题时会出现在这里');
      await page.mouse.move(-1, -1);
      await page.screenshot({ path: join(shotDir, shotFileName('通知-空栏', theme, 1440)) });
      await page.keyboard.press('Escape');
    }
  } finally {
    await electronApp.close();
  }
});
