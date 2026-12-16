// 覆盖：plugins/chat
import { expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { launchApp, prepareShot } from './helpers/appWindow';

/**
 * 走查第 87–90、96 条：回答里划选一段浮出「添加到会话」「回复」，挂成引用块随下一句话发出去；
 * 截图这类没存在电脑上的图粘贴进来挂成标红芯片、说清原因；打「/」的菜单分模板、命令两类，←→ 换类。
 * 全程只用 M5 假成员（它把收到的原话回成「收到第 N 轮：…」）。
 */

const FAKE = { label: '假成员（M5）' };

async function ready(page: Page, electronApp: ElectronApplication): Promise<void> {
  await expect(page.locator('.statusbar[data-connection="已连接"]')).toBeVisible();
  await prepareShot({ electronApp, page, theme: 'light', width: 1440 });
}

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

/** 在假成员的回答正文里选中一段字，再松开鼠标：选区浮条照真人划选那样弹出来。 */
async function selectInReply(page: Page, words: string): Promise<void> {
  await page.evaluate(
    ({ target, author }) => {
      // 只在假成员自己的回答里找：时间线上别人的回复里也可能带着同一句话。
      const blocks = [...document.querySelectorAll<HTMLElement>('[data-quote-source]')].filter(
        (node) => node.dataset['quoteSource'] === author,
      );
      const block = blocks.reverse().find((node) => (node.textContent ?? '').includes(target));
      if (block === undefined) throw new Error('回答里找不到要选的字');
      const walker = document.createTreeWalker(block, NodeFilter.SHOW_TEXT);
      for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
        const at = (node.textContent ?? '').indexOf(target);
        if (at < 0) continue;
        const range = document.createRange();
        range.setStart(node, at);
        range.setEnd(node, at + target.length);
        const selection = window.getSelection();
        selection?.removeAllRanges();
        selection?.addRange(range);
        document.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
        return;
      }
      throw new Error('要选的字不在同一段文字里');
    },
    { target: words, author: FAKE.label },
  );
}

test('划选回答「添加到会话」「回复」挂成引用块一起发；截图粘贴标红；斜杠菜单分两类', async () => {
  test.setTimeout(180_000);
  const { electronApp, page } = await launchApp();
  try {
    await ready(page, electronApp);
    await newGroup(page, '引用');
    // 没 @ 谁时按分工规则发给风；要引用假成员的回答就点名它（第二句同样）。
    // 点名照点名菜单插进框的写法用名字：名单按名字去重，建群框里勾到的这位编号不一定是 fake-member。
    // 自己那条把点名画成成员名，按原文找不到，所以不用 say：发出去、框清空就行，下面等回话。
    const composer = page.getByRole('textbox', { name: '消息输入框' });
    await composer.fill(`@${FAKE.label} 登录页要加记住我`);
    await composer.press('Enter');
    await expect(composer).toHaveValue('');
    const log = page.getByRole('log', { name: '对话消息' });
    await expect(log.getByText(/收到第 1 轮：.*登录页要加记住我/u)).toBeVisible();

    const quotes = page.locator('[data-kind="composer-quotes"] .composer-quote');

    // 添加到会话：引用块挂在框上，写明摘自谁
    await selectInReply(page, '登录页要加记住我');
    await page.getByRole('button', { name: '添加到会话' }).click();
    await expect(quotes).toHaveCount(1);
    await expect(quotes.first()).toHaveAttribute('data-kind', 'quote-add');
    await expect(quotes.first()).toContainText(FAKE.label);

    // 回复：再挂一段，光标落进框里接着写
    await selectInReply(page, '记住我');
    await page.getByRole('button', { name: '回复' }).click();
    await expect(quotes).toHaveCount(2);
    await expect(quotes.nth(1)).toHaveAttribute('data-kind', 'quote-reply');
    await expect(composer).toBeFocused();
    await expect(composer).toHaveValue('');

    // 移除一段只少那一段
    await quotes.nth(0).getByRole('button', { name: '移除这段引用' }).click();
    await expect(quotes).toHaveCount(1);

    // 发出去：成员收到的原话带「回复 成员：」和引用的那一行，框上的引用块清掉
    await composer.fill(`@${FAKE.label} 记住几天？`);
    await composer.press('Enter');
    await expect(quotes).toHaveCount(0);
    // 假成员把原话回成 Markdown：「> 」那行画成引用块，整条回答里找。
    const second = log.locator('[data-quote-source]').filter({ hasText: '收到第 2 轮' }).last();
    await expect(second).toContainText(`收到第 2 轮：回复 ${FAKE.label}：`);
    await expect(second.locator('blockquote')).toHaveText('记住我');
    await expect(second).toContainText('记住几天？');

    // 截图粘贴：剪贴板里只有一张没存盘的图，挂成标红芯片、画图片图标、写明要先存成文件
    await composer.focus();
    await page.evaluate(() => {
      const field = document.querySelector<HTMLTextAreaElement>('textarea.composer-field');
      if (field === null) throw new Error('没有输入框');
      const data = new DataTransfer();
      data.items.add(
        new File([new Uint8Array([137, 80, 78, 71])], 'image.png', { type: 'image/png' }),
      );
      field.dispatchEvent(
        new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }),
      );
    });
    const chip = page.locator('.composer-box .attachment-chip');
    await expect(chip).toHaveCount(1);
    await expect(chip).toHaveClass(/is-bad/);
    await expect(chip).toHaveAttribute('data-kind', 'image');
    await expect(page.locator('.attachment-error')).toContainText('先存成文件');
    await chip.getByRole('button', { name: '移除image.png' }).click();
    await expect(chip).toHaveCount(0);

    // 斜杠菜单：模板、命令两类，→ 换到命令
    await composer.fill('/导出');
    await expect(page.getByRole('tab', { name: '模板' })).toBeVisible();
    await composer.press('ArrowRight');
    const commands = page.getByRole('listbox', { name: '命令' });
    await expect(commands.getByRole('option')).toHaveText([/导出对话/]);
    await composer.press('Escape');
    await expect(commands).toBeHidden();
  } finally {
    await electronApp.close();
  }
});
