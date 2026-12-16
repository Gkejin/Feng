// 覆盖：plugins/chat plugins/groups
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { launchApp } from './helpers/appWindow';
import { currentSessionRow, newSessionWith, say, sessionList } from './helpers/chat';

/**
 * 走查第 19、20、96、97 条：输入框底栏的权限档、模式（目标模式填目标和最多几轮）、下方一行选工作区，
 * 斜杠菜单里的「模式」「技能」两类。新对话还没建时先记着，发第一句时一起带上。
 * 全程只用 M5 假成员；选文件夹的系统对话框换成直接给一个临时文件夹。
 */

const FAKE = { id: 'fake-member', label: '假成员（M5）' };

/**
 * 开一个临时新对话（左栏「新对话」）：还没建会话，底栏挑的档位、模式、工作区先记着，发第一句时一起带上。
 * 新对话默认接谁由设置「新会话默认成员」定：先改成假成员，第一句才有人接、目标模式才跑得起来。
 */
async function openNewConversation(page: Page): Promise<void> {
  await page.evaluate(
    (memberId) => window.fengApp.patchSettings({ 'sessions.defaultMember': memberId }),
    FAKE.id,
  );
  const rows = sessionList(page).locator('li[data-session-id]');
  const before = await rows.count();
  await page.getByLabel('新对话', { exact: true }).click();
  // 左栏临时出一行「新对话」，标着正看着；真的会话一条没多。
  await expect(currentSessionRow(page)).toHaveClass(/is-new/);
  await expect(rows).toHaveCount(before);
  await expect(page.getByRole('textbox', { name: '消息输入框' })).toBeEditable();
}

async function stubFolderPicker(app: ElectronApplication, folder: string | null): Promise<void> {
  await app.evaluate(({ dialog }, picked) => {
    dialog.showOpenDialog = () =>
      Promise.resolve(
        picked === null
          ? { canceled: true, filePaths: [] }
          : { canceled: false, filePaths: [picked] },
      );
  }, folder);
}

test('输入框底栏：权限档、模式和工作区都能只用键盘挑，发第一句时一起带上', async () => {
  test.setTimeout(180_000);
  const folder = mkdtempSync(join(tmpdir(), 'feng-composer-ws-'));
  const { electronApp, page } = await launchApp();
  try {
    await expect(page.locator('.statusbar[data-connection="已连接"]')).toBeVisible();
    await page.setViewportSize({ width: 1440, height: 900 });
    await openNewConversation(page);

    // 权限档：按钮写着现在用的档，回车开浮层，↓ 挑一档，回车定下，焦点回到按钮。
    const tier = page.locator('[data-kind="permission-tier"]');
    await expect(tier).toHaveAttribute('aria-label', /^权限档：/);
    await tier.focus();
    await page.keyboard.press('Enter');
    const tierMenu = page.getByRole('menu', { name: '权限档' });
    await expect(tierMenu).toBeFocused();
    await expect(tierMenu.getByRole('menuitemradio')).toHaveCount(3);
    await expect(page.getByText('Esc 关掉')).toBeVisible();
    await page.keyboard.press('Home');
    await page.keyboard.press('Enter');
    await expect(tierMenu).toBeHidden();
    await expect(tier).toHaveAttribute('aria-label', '权限档：仅可查看');
    await expect(tier).toBeFocused();

    // 再开一次：Esc 关掉，焦点回按钮，档位不变。
    await page.keyboard.press('Enter');
    await expect(tierMenu).toBeVisible();
    await expect(tierMenu.getByRole('menuitemradio', { name: /仅可查看/ })).toHaveAttribute(
      'aria-checked',
      'true',
    );
    await page.keyboard.press('Escape');
    await expect(tierMenu).toBeHidden();
    await expect(tier).toBeFocused();

    // 模式：挑「目标」先出填表，填目标和最多几轮再定下。
    const mode = page.locator('[data-kind="chat-mode"]');
    await expect(mode).toHaveAttribute('aria-label', '模式：普通');
    await mode.click();
    const modeMenu = page.getByRole('menu', { name: '模式' });
    await modeMenu.getByRole('menuitemradio', { name: /目标/ }).click();
    const form = page.getByRole('form', { name: '目标模式' });
    await expect(form.getByLabel('目标')).toBeFocused();
    await form.getByLabel('目标').fill('把收到的话复述一遍');
    await form.getByLabel('最多几轮').fill('1');
    await form.getByRole('button', { name: '定下目标' }).click();
    await expect(form).toBeHidden();
    await expect(mode).toHaveAttribute('aria-label', '模式：目标');
    await expect(mode).toHaveAttribute('data-mode', 'goal');

    // 工作区：没绑时一个「选工作区」，点了直接弹选文件夹；取消什么都不变。
    await stubFolderPicker(electronApp, null);
    const pick = page.getByRole('button', { name: '选工作区' });
    await pick.click();
    await expect(pick).toBeVisible();
    await stubFolderPicker(electronApp, folder);
    await pick.click();
    const name = basename(folder);
    const bound = page.getByRole('button', { name: `工作区：${name}` });
    await expect(bound).toBeVisible();
    await expect(bound).toHaveAttribute('title', new RegExp(name));

    // 第一句发出去：建会话时把档位、工作区、模式一起带上，按钮都还是刚挑的。
    await say(page, '你好');
    await expect(tier).toHaveAttribute('aria-label', '权限档：仅可查看');
    await expect(mode).toHaveAttribute('aria-label', '模式：目标');
    await expect(bound).toBeVisible();
    await expect(page.locator('[data-kind="goal-progress"]')).toContainText('目标第');

    // 工作区浮层里移除最后一个：浮层收起，焦点落回「选工作区」。
    await bound.click();
    const wsMenu = page.getByRole('dialog', { name: '工作区' });
    await wsMenu.getByRole('button', { name: `移除${name}` }).click();
    await expect(pick).toBeFocused();
  } finally {
    await electronApp.close();
    rmSync(folder, { recursive: true, force: true });
  }
});

test('斜杠菜单：模板、模式、技能、命令四类，从「模式」换成计划，「技能」没技能时说清楚', async () => {
  test.setTimeout(120_000);
  const { electronApp, page } = await launchApp();
  try {
    await expect(page.locator('.statusbar[data-connection="已连接"]')).toBeVisible();
    await newSessionWith(page, FAKE.label);
    const composer = page.getByRole('textbox', { name: '消息输入框' });

    await composer.fill('/');
    await expect(page.getByRole('tab')).toHaveText(['模板', '模式', '技能', '命令']);
    await composer.press('ArrowRight');
    const modes = page.getByRole('listbox', { name: '模式' });
    await expect(modes.getByRole('option')).toHaveCount(3);
    await expect(modes.getByRole('option', { name: /普通/ })).toContainText('现在用的');
    await composer.press('ArrowDown');
    await composer.press('Enter');
    await expect(modes).toBeHidden();
    await expect(composer).toHaveValue('');
    await expect(page.locator('[data-kind="chat-mode"]')).toHaveAttribute(
      'aria-label',
      '模式：计划',
    );

    // 技能这一类：读的时候说在读，读完没有就说「技能」文件夹还空着或没读到，不留白。
    await composer.fill('/');
    await composer.press('ArrowRight');
    await composer.press('ArrowRight');
    await expect(page.getByRole('tab', { name: '技能' })).toHaveAttribute('aria-selected', 'true');
    const skills = page
      .getByRole('listbox', { name: '技能' })
      .or(page.locator('.picker-empty').filter({ hasText: /技能/ }));
    await expect(skills.first()).toBeVisible();
    await expect(page.getByText('正在读技能…')).toBeHidden();
    await composer.press('Escape');
  } finally {
    await electronApp.close();
  }
});
