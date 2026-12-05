// 覆盖：plugins/render-run
import { rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { launchApp, reviewShots } from './helpers/appWindow';

const FAKE = { id: 'fake-member', label: '假成员（M5）' };
type TW = Window & {
  fengApp: Window['fengApp'] & {
    groupsCommand(payload: Record<string, unknown>): Promise<unknown>;
    acpCommand(payload: { op: string; payload?: Record<string, unknown> }): Promise<unknown>;
    renderRunCommand(payload: { op: string; payload?: Record<string, unknown> }): Promise<unknown>;
  };
};
interface State {
  readonly restores?: readonly { readonly mode: string }[];
}
async function command(
  page: Page,
  which: 'groupsCommand' | 'acpCommand' | 'renderRunCommand',
  op: string,
  payload: Record<string, unknown> = {},
) {
  await page.evaluate(
    async ({ which, op, payload }) => {
      const api = (window as unknown as TW).fengApp;
      await (which === 'groupsCommand'
        ? api.groupsCommand({ op, ...payload })
        : api[which]({ op, payload }));
    },
    { which, op, payload },
  );
}
async function state(app: ElectronApplication): Promise<State | undefined> {
  return app.evaluate(
    () =>
      (
        globalThis as typeof globalThis & {
          __fengAppDebug?: { renderRunStates?: State[] };
        }
      ).__fengAppDebug?.renderRunStates?.slice(-1)[0],
  );
}

test('S19b 还原入口、附件、排队在界面上可用', async () => {
  test.setTimeout(180000);
  // 假成员见到 s19-hold 就先不回完，等这个文件出现才往下走：排队的几步不用跟回话抢时间
  const release = join(
    tmpdir(),
    `pa-e2e-s19b-release-${String(process.pid)}-${String(Date.now())}`,
  );
  const { electronApp, page, dataDir } = await launchApp({
    env: { FAKE_AGENT_HOLD_FILE: release },
  });
  try {
    await expect(page.locator('.statusbar[data-connection="已连接"]')).toBeVisible();
    await command(page, 'groupsCommand', 'createGroup', {
      id: 'g-s19b',
      name: 'S19b',
      members: [FAKE],
    });
    // createGroup 不切当前群，切过去标题才是 S19b
    await command(page, 'groupsCommand', 'switchGroup', { groupId: 'g-s19b' });
    await expect(page.getByRole('heading', { name: 'S19b' })).toBeVisible();
    const logFile = join(dataDir ?? '', 'm6-fake-agent.log');
    await command(page, 'acpCommand', 'start', { sessionId: 's19b-session', logFile });
    const composer = page.getByRole('textbox', { name: '消息输入框' });
    await composer.fill('m6-kinds compact');
    await composer.press('Enter');
    await expect(composer).toHaveValue('');
    await expect(page.locator('[data-kind="work"]').first().locator('.work-toggle')).toBeVisible();

    // 三种还原：入口在用户消息上，选档后要确认；后端三种模式各走一次。
    await command(page, 'acpCommand', 'checkpoints', {});
    const user = page.locator('[data-entry="user"]').last();
    const modes = [
      { name: '只还原文件', confirm: '还原文件', mode: 'code' },
      { name: '只还原对话', confirm: /^收起 \d+ 条$/, mode: 'conversation' },
      { name: '文件和对话都还原', confirm: '都还原', mode: 'both' },
    ] as const;
    const hoverUser = async (): Promise<void> => {
      await user.scrollIntoViewIfNeeded();
      await user.hover();
    };
    await reviewShots({
      electronApp,
      page,
      screen: 'S19',
      subject: 'S19-你说的话-悬停',
      arrange: hoverUser,
    });
    // 改了重发：那条话就地变成多行输入，原文填好；「不改了」回到原样
    await user.hover();
    await user.getByRole('button', { name: '改了重发' }).click();
    const editBox = user.getByRole('textbox', { name: '改这句' });
    await expect(editBox).toBeVisible();
    await reviewShots({
      electronApp,
      page,
      screen: 'S19',
      subject: 'S19-改了重发',
      arrange: async () => {
        await editBox.scrollIntoViewIfNeeded();
      },
    });
    await user.getByRole('button', { name: '不改了' }).click();
    await expect(editBox).toHaveCount(0);
    for (const item of modes) {
      await user.hover();
      await user.getByRole('button', { name: '回到这句之前' }).click();
      if (item.mode === 'code') {
        // 标题和三项名字左边对齐到同一条线；最长一行右边也留 12，不贴边
        const menu = page.locator('.restore-popover');
        await expect(menu).toBeVisible();
        await expect(menu).toContainText(/从这句起的 \d+ 条收起/);
        const edges = await menu.evaluate((node) => {
          const box = node.getBoundingClientRect();
          const range = (element: Element) => {
            const r = document.createRange();
            r.selectNodeContents(element);
            return r.getBoundingClientRect();
          };
          const title = node.querySelector('.restore-title');
          const names = [...node.querySelectorAll('.restore-option span')];
          const lines = [...node.querySelectorAll('.restore-option span, .restore-option small')];
          return {
            titleLeft: title === null ? -1 : range(title).left - box.left,
            nameLefts: names.map((n) => range(n).left - box.left),
            rightGap: Math.min(...lines.map((n) => box.right - range(n).right)),
          };
        });
        for (const left of edges.nameLefts)
          expect(Math.abs(left - edges.titleLeft)).toBeLessThan(1.5);
        expect(edges.rightGap).toBeGreaterThanOrEqual(11.5);
        await reviewShots({
          electronApp,
          page,
          screen: 'S19',
          subject: 'S19-还原菜单',
          arrange: async () => {
            await expect(menu).toBeVisible();
          },
        });
      }
      await page.getByRole('button', { name: new RegExp(item.name) }).click();
      if (item.mode === 'code') {
        const confirm = page.getByRole('button', { name: item.confirm, exact: true });
        await reviewShots({
          electronApp,
          page,
          screen: 'S19',
          subject: 'S19-还原前确认',
          arrange: async () => {
            await expect(confirm).toBeVisible();
          },
        });
      }
      await page.getByRole('button', { name: item.confirm, exact: true }).click();
      await expect
        .poll(
          async () =>
            (await state(electronApp))?.restores?.some((entry) => entry.mode === item.mode) ??
            false,
          { timeout: 15000 },
        )
        .toBe(true);
    }
    await expect(user.locator('[data-kind="restore"]')).toContainText('你把文件和对话都还原到了');
    await reviewShots({
      electronApp,
      page,
      screen: 'S19',
      subject: 'S19-还原后',
      arrange: async () => {
        await user.locator('[data-kind="restore"]').scrollIntoViewIfNeeded();
      },
    });

    // 附件：文件要真在磁盘上，才拿得到它在电脑上的位置（Electron 32 起只能经 webUtils.getPathForFile 取）。
    // 芯片写名字和大小；跟着这句话一起发出去，成员收到的正文末尾有附件位置，你那句话下面挂只读芯片。
    await expect(page.locator('.composer').getByRole('button', { name: '停止' })).toHaveCount(0);
    const attachment = join(dataDir ?? '', '需求.txt');
    writeFileSync(attachment, '附件内容', 'utf8');
    await page.locator('input[aria-label="选择附件"]').setInputFiles(attachment);
    const chip = page.locator('.composer-box .attachment-chip');
    await expect(chip).toContainText('需求.txt');
    await expect(chip.locator('.attachment-size')).toHaveText('12 B');
    await expect(chip).not.toHaveClass(/is-bad/);
    await reviewShots({
      electronApp,
      page,
      screen: 'S19',
      subject: 'S19-附件芯片',
    });
    await composer.fill('看看这份需求');
    await composer.press('Enter');
    await expect(chip).toHaveCount(0);
    // 成员收到的正文末尾带附件位置：假成员把收到的原话回成「收到第 N 轮：…」
    await expect(
      page
        .locator('[data-entry="turn"]')
        .filter({ hasText: '收到第' })
        .filter({ hasText: '看看这份需求' }),
    ).toContainText('[附件:需求.txt:', { timeout: 15000 });
    const sent = page.locator('[data-entry="user"]').filter({ hasText: '看看这份需求' });
    await expect(sent.locator('.attachment-chips.is-sent .attachment-chip')).toContainText(
      '需求.txt',
    );
    await expect(sent).not.toContainText('[附件:');

    // 排队：成员还在回话时回车先排着；带附件的只露附件名。Alt+上键调先后、改、删都在排队条上就地做。
    await composer.fill('s19-hold 先把需求理一遍');
    await composer.press('Enter');
    await expect(page.locator('.composer').getByRole('button', { name: '停止' })).toBeVisible();
    await expect(page.getByText('成员还在回话：回车排队，Ctrl+回车下一步就发')).toBeVisible();
    await page.locator('input[aria-label="选择附件"]').setInputFiles(attachment);
    for (const text of ['排队甲', '排队乙', '排队丙']) {
      await composer.fill(text);
      await composer.press('Enter');
      await expect(composer).toHaveValue('');
    }
    const queue = page.locator('[data-kind="queue"]');
    const rows = queue.locator('.queue-item');
    await expect(queue).toContainText('排队等发 3 条');
    await expect(rows).toHaveCount(3);
    await expect(rows.nth(0)).toContainText('排队甲（附件：需求.txt）');
    await expect(queue).not.toContainText('[附件:');
    await expect(queue.locator('.queue-grip')).toHaveCount(3);
    await reviewShots({
      electronApp,
      page,
      screen: 'S19',
      subject: 'S19-排队条',
    });
    await rows.nth(1).getByRole('button', { name: '下一步就发' }).focus();
    await page.keyboard.press('Alt+ArrowUp');
    await expect(rows.nth(0)).toContainText('排队乙');
    await rows.nth(1).getByRole('button', { name: '改这句' }).click();
    const edit = queue.getByRole('textbox', { name: '改这句' });
    await expect(edit).toHaveValue('排队甲');
    await edit.fill('排队甲改过');
    await edit.press('Enter');
    await expect(rows.nth(1)).toContainText('排队甲改过（附件：需求.txt）');
    await rows.nth(2).getByRole('button', { name: '删这句' }).click();
    await expect(queue).toContainText('排队等发 2 条');
    // Ctrl+回车不排队：这句直接交给成员，排在它手上那句后面
    await composer.fill('插一句');
    await composer.press('Control+Enter');
    await expect(page.locator('[data-entry="user"]').filter({ hasText: '插一句' })).toHaveCount(1);
    await expect(queue).toContainText('排队等发 2 条');

    // 放行：手上两句都回完了，排着的按调过的顺序一句句发，排队条收起
    writeFileSync(release, '', 'utf8');
    await expect(queue).toHaveCount(0, { timeout: 30000 });
    const said = page.locator('[data-entry="user"]');
    await expect(said.filter({ hasText: '排队乙' })).toHaveCount(1);
    await expect(said.filter({ hasText: '排队甲改过' })).toHaveCount(1);
    await expect(
      page
        .locator('[data-entry="turn"]')
        .filter({ hasText: '收到第' })
        .filter({ hasText: '排队甲改过' }),
    ).toContainText('[附件:需求.txt:', { timeout: 15000 });
    const order = await said.allTextContents();
    const at = (text: string): number => order.findIndex((line) => line.includes(text));
    expect(at('插一句')).toBeLessThan(at('排队乙'));
    expect(at('排队乙')).toBeLessThan(at('排队甲改过'));
  } finally {
    await electronApp.close();
    rmSync(release, { force: true });
  }
});
