// 覆盖：plugins/approvals/client/ui plugins/chat/client/ui tools/fake-agent
import { expect, test, type Page } from '@playwright/test';
import { launchApp } from './helpers/appWindow';
import { groups, say } from './helpers/chat';

/**
 * 问答卡（走查 99）：成员一次问三道题，卡上一次只看一题，「第 n 项，共 m 项」翻页，字母键挑选项，
 * 推荐项带「推荐」，多选能勾几项，「其他回答」能自己写；没答完按「全部发送」说清是哪一项、不发出去；
 * 答完成员接着说，焦点回输入框；等你答时对话头写「需要您的输入」。
 * 只用假成员（tools/fake-agent 的 q99-cards），Linux 上不跑，照 Windows 写。
 */

const FAKE = { id: 'fake-member', label: '假成员（M5）' };

async function ready(page: Page): Promise<void> {
  await expect(page.locator('.statusbar[data-connection="已连接"]')).toBeVisible();
  await groups(page, { op: 'createGroup', id: 'g-q99', name: '问答卡', members: [FAKE] });
  await groups(page, { op: 'switchGroup', groupId: 'g-q99' });
}

test('问答卡：一次一题、字母键挑、推荐标、多选、其他回答、全部发送校验，答完回输入框', async () => {
  test.setTimeout(150_000);
  const { electronApp, page } = await launchApp();
  try {
    await ready(page);
    await say(page, 'q99-cards 开工');
    const card = page.locator('section.question-card[data-approval-id]');
    await expect(card).toBeVisible();
    await expect(card.locator('.slip-head')).toContainText('需要您的输入');
    // 等你答时对话头的状态也写「需要您的输入」。
    await expect(page.locator('.sheet-head')).toContainText('需要您的输入');

    // 第一题：单选，A、B、C 加最后一行「其他回答」；推荐的那项带「推荐」。
    await expect(card.getByRole('navigation', { name: '翻题' })).toContainText('第 1 项，共 3 项');
    const first = card.getByRole('radiogroup', { name: '用哪个库' });
    await expect(first.locator('.question-option')).toHaveCount(4);
    await expect(first.locator('.question-option').nth(1)).toContainText('推荐');
    await expect(first.locator('.question-option').nth(3)).toContainText('其他回答');

    // 什么都没答就全部发送：翻回没答的那题，说清是第几项，卡还在。
    await card.getByRole('button', { name: /全部发送/ }).click();
    await expect(card.getByRole('alert')).toContainText('第 1 项');

    // 按字母键挑 B，选上打勾。
    await first.locator('.question-input').first().focus();
    await page.keyboard.press('b');
    await expect(first.getByRole('radio', { name: /乙库/ })).toBeChecked();

    // 选「其他回答」出一个框，自己写一句。
    await page.keyboard.press('d');
    const other = card.getByRole('textbox', { name: '用哪个库：自己写的回答' });
    await expect(other).toBeFocused();
    await other.fill('丁库');

    // 下一项：多选，能勾两项；「可多选」只写一次。
    await card.getByRole('button', { name: '下一项' }).click();
    await expect(card.getByRole('navigation', { name: '翻题' })).toContainText('第 2 项，共 3 项');
    const second = card.getByRole('group', { name: '要改哪几处' });
    await expect(card.getByText('可多选', { exact: true })).toHaveCount(1);
    // 真的复选框藏在整行底下只留给读屏和键盘，人点的是整行：点行勾上，两项都勾着。
    for (const name of ['页头', '页脚']) {
      await second.locator('.question-option').filter({ hasText: name }).click();
      await expect(second.getByRole('checkbox', { name: new RegExp(name) })).toBeChecked();
    }
    await expect(second.getByRole('checkbox', { checked: true })).toHaveCount(2);

    // PageDown 也能翻；第三题是写一句、可不答，空着也能发。
    await page.keyboard.press('PageDown');
    await expect(card.getByRole('navigation', { name: '翻题' })).toContainText('第 3 项，共 3 项');
    await expect(card.getByRole('button', { name: '下一项' })).toBeDisabled();

    await card.getByRole('button', { name: /全部发送/ }).click();
    await expect(card).toHaveCount(0);
    await expect(page.getByRole('textbox', { name: '消息输入框' })).toBeFocused();
    await expect(
      page.locator('[data-entry="turn"]').filter({ hasText: '收到：丁库；head、foot' }),
    ).toBeVisible();
    await expect(page.locator('.sheet-head')).not.toContainText('需要您的输入');
  } finally {
    await electronApp.close();
  }
});

test('问答卡：不答就回成员不答，卡收走', async () => {
  test.setTimeout(150_000);
  const { electronApp, page } = await launchApp();
  try {
    await ready(page);
    await say(page, 'q99-cards 再来');
    const card = page.locator('section.question-card[data-approval-id]');
    await expect(card).toBeVisible();
    await card.getByRole('button', { name: /不答/ }).click();
    await expect(card).toHaveCount(0);
    await expect(
      page.locator('[data-entry="turn"]').filter({ hasText: '不答也行，我先按老样子做。' }),
    ).toBeVisible();
  } finally {
    await electronApp.close();
  }
});
